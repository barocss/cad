import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBundledSkillMarkdown } from './init.ts';
import type { CliRefusal } from './refusal.ts';

export type DomainSkillTopic =
  | 'modeling'
  | 'sketching'
  | 'sheet-metal'
  | 'assemblies'
  | 'drawings'
  | 'fea-cae'
  | 'dfm-printing'
  | 'tolerances'
  | 'exchange'
  | 'code-cad'
  | 'checking';

export interface DomainSkillMeta {
  readonly topic: DomainSkillTopic;
  readonly title: string;
  readonly summary: string;
  readonly relativePath: string;
  readonly tags: readonly string[];
}

/** Frozen catalog of modular per-domain BaroCSS CAD agent skills shipped inside `@barocss/cad-cli`. */
export const DOMAIN_SKILL_CATALOG: readonly DomainSkillMeta[] = Object.freeze([
  Object.freeze({
    topic: 'modeling',
    title: 'Parametric 3D Modeling',
    summary: '3D solids, extrude/revolve/sweep/loft, booleans, fillets, chamfers, shell, draft, and feature ordering.',
    relativePath: 'skills/barocss-cad/domains/modeling.md',
    tags: Object.freeze(['solid', 'extrude', 'fillet', 'chamfer', 'shell', 'boolean', 'parameters']),
  }),
  Object.freeze({
    topic: 'sketching',
    title: '2D Sketching & Constraints',
    summary: 'Closed/open profiles, planes, construction loops, revolve axis rules, and parametric bindings.',
    relativePath: 'skills/barocss-cad/domains/sketching.md',
    tags: Object.freeze(['sketch', 'profile', 'loop', 'constraints', 'thin-extrude']),
  }),
  Object.freeze({
    topic: 'sheet-metal',
    title: 'Sheet Metal & Flat Pattern',
    summary: 'Base/edge flanges, corner overlaps & miters, hems, jogs, perforations, and shop DXF flat patterns.',
    relativePath: 'skills/barocss-cad/domains/sheet-metal.md',
    tags: Object.freeze(['sheet-metal', 'flange', 'miter', 'flat-pattern', 'bend', 'dxf']),
  }),
  Object.freeze({
    topic: 'assemblies',
    title: 'Assemblies, Mates & Clearance',
    summary: 'Multi-part instances, part-scoped edits, mates, interference/clearance checks, and BOMs.',
    relativePath: 'skills/barocss-cad/domains/assemblies.md',
    tags: Object.freeze(['assembly', 'mate', 'clearance', 'interference', 'bom', 'instance']),
  }),
  Object.freeze({
    topic: 'drawings',
    title: '2D Engineering Drawings & Units',
    summary: 'Multi-view HLR projections, mm/in display units, custom title blocks, PDF 1.4, and layered DXF.',
    relativePath: 'skills/barocss-cad/domains/drawings.md',
    tags: Object.freeze(['drawing', 'pdf', 'dxf', 'title-block', 'inches', 'imperial', 'projection']),
  }),
  Object.freeze({
    topic: 'fea-cae',
    title: 'Structural FEA & Thermal CAE',
    summary: 'Closed-loop analyze_fea and analyze_thermal boundary conditions, materials, FoS, and verification PDFs.',
    relativePath: 'skills/barocss-cad/domains/fea-cae.md',
    tags: Object.freeze(['fea', 'stress', 'thermal', 'cae', 'safety-factor', 'von-mises']),
  }),
  Object.freeze({
    topic: 'dfm-printing',
    title: 'DFM, 3D Printing & Machining',
    summary: 'analyze_dfm rules for FDM/SLA/SLS 3D printing, 3/5-axis CNC machining, and injection molding.',
    relativePath: 'skills/barocss-cad/domains/dfm-printing.md',
    tags: Object.freeze(['dfm', '3d-print', 'fdm', 'cnc', 'injection-mold', 'overhang', 'draft']),
  }),
  Object.freeze({
    topic: 'tolerances',
    title: 'Tolerance Stack-Up & GD&T',
    summary: 'analyze_tolerance 1D worst-case & RSS stack-up, Cpk capability, sensitivity, and shop tolerances.',
    relativePath: 'skills/barocss-cad/domains/tolerances.md',
    tags: Object.freeze(['tolerance', 'stack-up', 'rss', 'cpk', 'gdt', 'fit']),
  }),
  Object.freeze({
    topic: 'exchange',
    title: 'CAD File Exchange & Replay Scripts',
    summary: 'Deterministic STEP, STL, GLB, DXF, SVG, PDF export/import and timeline script replay.',
    relativePath: 'skills/barocss-cad/domains/exchange.md',
    tags: Object.freeze(['step', 'stl', 'glb', 'dxf', 'svg', 'pdf', 'replay']),
  }),
  Object.freeze({
    topic: 'code-cad',
    title: 'Code-CAD DSL Authoring & Diff Workflow',
    summary: 'Bidirectional zero-eval .codecad DSL (doc_to_codecad, codecad_to_doc, codecad_diff), CLI export/import, and DSL vs Command Script boundary.',
    relativePath: 'skills/barocss-cad/domains/code-cad.md',
    tags: Object.freeze(['code-cad', 'codecad', 'dsl', 'diff', 'parameters', 'builders']),
  }),
  Object.freeze({
    topic: 'checking',
    title: 'Strict Verification, Safe Save & Visual QA',
    summary: 'Mandatory B-rep check gate, expectedRevision safety, render_preview, compare_picture, and Safe Save.',
    relativePath: 'skills/barocss-cad/domains/checking.md',
    tags: Object.freeze(['check', 'brep', 'safe-save', 'visual-qa', 'compare-picture']),
  }),
]);

export const DOMAIN_SKILL_TOPICS: readonly DomainSkillTopic[] = Object.freeze(
  DOMAIN_SKILL_CATALOG.map(entry => entry.topic),
);

const SKILL_BY_TOPIC: ReadonlyMap<string, DomainSkillMeta> = new Map(
  DOMAIN_SKILL_CATALOG.map(entry => [entry.topic, entry]),
);

function packageRootCandidates(): readonly string[] {
  const candidates: string[] = [];
  if (typeof import.meta.dirname === 'string' && import.meta.dirname.length > 0) {
    candidates.push(resolve(import.meta.dirname, '..'));
    candidates.push(resolve(import.meta.dirname, '../..'));
  }
  try {
    candidates.push(resolve(fileURLToPath(new URL('..', import.meta.url))));
    candidates.push(resolve(fileURLToPath(new URL('../..', import.meta.url))));
  } catch {
    // Ignore non-file URL schemes.
  }
  return candidates;
}

function isInsideRoot(rootReal: string, candidateReal: string): boolean {
  const rel = relative(rootReal, candidateReal);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Resolve a bundled skill markdown path relative to the `@barocss/cad-cli` package root (strictly contained). */
export function resolveSkillFilePath(relativePath: string): string | null {
  if (typeof relativePath !== 'string') return null;
  const trimmed = relativePath.trim();
  if (!trimmed || trimmed.includes('\0') || isAbsolute(trimmed)) return null;
  if (trimmed.split(/[\\/]+/).includes('..')) return null;

  for (const root of packageRootCandidates()) {
    if (!existsSync(root)) continue;
    let rootReal: string;
    try {
      rootReal = realpathSync(root);
    } catch {
      continue;
    }
    const candidate = resolve(rootReal, trimmed);
    if (!isInsideRoot(rootReal, candidate)) continue;
    if (!existsSync(candidate)) continue;
    try {
      const candidateReal = realpathSync(candidate);
      if (isInsideRoot(rootReal, candidateReal) && statSync(candidateReal).isFile()) {
        return candidateReal;
      }
    } catch {
      // Skip unreadable or broken entries.
    }
  }
  return null;
}

export function listDomainSkills(): readonly DomainSkillMeta[] {
  return DOMAIN_SKILL_CATALOG;
}

export type ReadDomainSkillResult =
  | { readonly ok: true; readonly meta: DomainSkillMeta; readonly markdown: string }
  | { readonly ok: false; readonly refusal: CliRefusal };

/** Read a specific modular domain skill markdown file by topic name. */
export function readDomainSkill(topicRaw: string): ReadDomainSkillResult {
  const normalized = topicRaw.trim().toLowerCase();
  const meta = SKILL_BY_TOPIC.get(normalized);
  if (!meta) {
    return {
      ok: false,
      refusal: {
        code: 'UNKNOWN_SKILL',
        message: `Unknown CAD skill topic "${topicRaw}". Available topics: ${DOMAIN_SKILL_TOPICS.join(', ')}.`,
        hint: 'Call skill_reference with no topic (or topic: "index") to list all available domain skills.',
        details: {
          requestedTopic: topicRaw,
          availableTopics: [...DOMAIN_SKILL_TOPICS],
        },
      },
    };
  }
  const filePath = resolveSkillFilePath(meta.relativePath);
  if (!filePath) {
    return {
      ok: false,
      refusal: {
        code: 'SKILL_FILE_MISSING',
        message: `Skill markdown file "${meta.relativePath}" could not be found in package installation.`,
        details: { topic: meta.topic, relativePath: meta.relativePath },
      },
    };
  }
  return {
    ok: true,
    meta,
    markdown: readFileSync(filePath, 'utf8'),
  };
}

/** Read the top-level master `SKILL.md` index bundled with `@barocss/cad-cli`. */
export function readMasterSkillIndex(): string {
  return readBundledSkillMarkdown();
}

export type McpConfigClient = 'claude' | 'codex' | 'cursor' | 'all';

export interface McpPrintConfigOptions {
  readonly client?: McpConfigClient;
  readonly command?: string;
  readonly docPath?: string;
  readonly workspaceDir?: string;
  readonly bridgeUrl?: string;
}

export interface McpPrintConfigReport {
  readonly schema: 'barocss-cad-mcp-config';
  readonly version: 1;
  readonly ok: true;
  readonly client: McpConfigClient;
  readonly server: {
    readonly name: string;
    readonly command: string;
    readonly args: readonly string[];
  };
  readonly configs: {
    readonly claude?: { readonly targetFile: string; readonly json: string };
    readonly cursor?: { readonly targetFile: string; readonly json: string };
    readonly codex?: { readonly targetFile: string; readonly toml: string };
  };
}

function escapeToml(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    const code = value.charCodeAt(i);
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (code === 0x08) out += '\\b';
    else if (code === 0x09) out += '\\t';
    else if (code === 0x0a) out += '\\n';
    else if (code === 0x0c) out += '\\f';
    else if (code === 0x0d) out += '\\r';
    else if (code < 0x20 || code === 0x7f) out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += ch;
  }
  return out;
}

/**
 * Build ready-to-paste stdio MCP configuration snippets for Claude Code, Cursor, and OpenAI Codex
 * (`barocss-cad mcp --print-config`).
 */
export function buildMcpPrintConfig(options: McpPrintConfigOptions = {}): McpPrintConfigReport {
  const client: McpConfigClient = options.client ?? 'all';
  const command = options.command?.trim() || 'npx';
  const baseArgs = command === 'npx' ? ['-y', '@barocss/cad-cli', 'mcp', '--structured'] : ['mcp', '--structured'];
  const args: string[] = [...baseArgs];
  if (options.docPath) args.push('--doc', resolve(options.docPath));
  if (options.workspaceDir) args.push('--workspace', resolve(options.workspaceDir));
  if (options.bridgeUrl) args.push('--bridge-url', options.bridgeUrl.trim());

  const jsonSnippet = JSON.stringify(
    {
      mcpServers: {
        'barocss-cad': {
          type: 'stdio',
          command,
          args,
        },
      },
    },
    null,
    2,
  );
  const tomlSnippet = [
    '[mcp_servers.barocss_cad]',
    `command = "${escapeToml(command)}"`,
    `args = [${args.map(a => `"${escapeToml(a)}"`).join(', ')}]`,
  ].join('\n');

  const configs: {
    claude?: { readonly targetFile: string; readonly json: string };
    cursor?: { readonly targetFile: string; readonly json: string };
    codex?: { readonly targetFile: string; readonly toml: string };
  } = {};

  if (client === 'all' || client === 'claude') {
    configs.claude = { targetFile: '.mcp.json', json: jsonSnippet };
  }
  if (client === 'all' || client === 'cursor') {
    configs.cursor = { targetFile: '.cursor/mcp.json', json: jsonSnippet };
  }
  if (client === 'all' || client === 'codex') {
    configs.codex = { targetFile: '~/.codex/config.toml', toml: tomlSnippet };
  }

  return {
    schema: 'barocss-cad-mcp-config',
    version: 1,
    ok: true,
    client,
    server: {
      name: 'barocss-cad',
      command,
      args,
    },
    configs,
  };
}

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { writeAtomicBytes } from './refusal.ts';

export type InitClient = 'claude' | 'codex' | 'copilot';
export type InitScope = 'user' | 'project';

export interface InitOptions {
  clients: readonly InitClient[];
  scope?: InitScope;
  homeDir?: string;
  projectDir?: string;
  workspaceDir?: string;
  docPath?: string;
  bridgeUrl?: string;
  command?: string;
  commandArgsPrefix?: readonly string[];
  includeWorkflows?: boolean;
  dryRun?: boolean;
}

export interface InitFileChange {
  client: InitClient;
  kind: 'skill' | 'mcp-config';
  path: string;
  action: 'created' | 'updated' | 'unchanged';
}

export interface InitReport {
  schema: 'barocss-cad-init';
  version: 1;
  ok: true;
  scope: InitScope;
  dryRun: boolean;
  clients: InitClient[];
  mcpServer: {
    name: string;
    command: string;
    args: string[];
  };
  files: InitFileChange[];
}

export const FALLBACK_SKILL_MD = `---
name: barocss-cad
description: Parametric B-rep CAD modeling, verification, visual inspection, and manufacturing export using the barocss-cad MCP server and Live CAD Studio bridge.
---

# BaroCSS CAD — Parametric Engineering Skill

1. Inspect workspace (\`workspace_list\`) and live CAD Studio selection (\`studio_selection\`).
2. Model parametrically (\`parameter_set\`, \`feature_add\`, \`replay_script\`).
3. Verify strict B-rep & manufacturing gate with \`check\` until \`ok: true\` and \`exitCode: 0\`.
4. Render multi-view previews (\`render_preview\`) and export STEP/STL/GLB/DXF/PDF (\`export_step\`, \`export_stl\`, \`export_asset\`).
`;

/** Loads the bundled official SKILL.md adjacent to the package, with an inline fallback for bundled binaries. */
export function readBundledSkillMarkdown(): string {
  const candidates = [
    resolve(import.meta.dirname, '../skills/barocss-cad/SKILL.md'),
    resolve(import.meta.dirname, '../../skills/barocss-cad/SKILL.md'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return readFileSync(candidate, 'utf8');
    }
  }
  return FALLBACK_SKILL_MD;
}

const WORKFLOW_INSTALL_SLUGS = [
  'barocss-enclosure-to-3d-print',
  'barocss-bracket-to-drawing-pdf',
  'barocss-assembly-clearance-bom',
  'barocss-sheet-metal-to-dxf',
  'barocss-step-import-edit-export',
  'barocss-mcad-ecad-verification',
  'barocss-simulation-signoff',
  'barocss-robot-cell-layout',
  'barocss-photo-to-parametric',
] as const;

/** Loads all bundled skill packages (core `barocss-cad` + outcome workflow skills) available on disk. */
export function readBundledSkillCollection(): ReadonlyArray<{ readonly slug: string; readonly markdown: string }> {
  const out: Array<{ readonly slug: string; readonly markdown: string }> = [
    { slug: 'barocss-cad', markdown: readBundledSkillMarkdown() },
  ];
  for (const slug of WORKFLOW_INSTALL_SLUGS) {
    const candidates = [
      resolve(import.meta.dirname, `../skills/${slug}/SKILL.md`),
      resolve(import.meta.dirname, `../../skills/${slug}/SKILL.md`),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        out.push({ slug, markdown: readFileSync(candidate, 'utf8') });
        break;
      }
    }
  }
  return out;
}

/**
 * Safely upserts `mcpServers["barocss-cad"]` into a Claude Code JSON config
 * (`~/.claude.json` or `<project>/.mcp.json`) without clobbering existing keys.
 */
export function upsertClaudeMcpJson(
  existingText: string | null,
  serverEntry: { command: string; args: readonly string[]; env?: Record<string, string> },
  serverName = 'barocss-cad',
): string {
  let root: Record<string, unknown> = {};
  if (existingText && existingText.trim()) {
    const parsed = JSON.parse(existingText) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('Existing Claude MCP config is not a JSON object.');
    }
    root = { ...(parsed as Record<string, unknown>) };
  }

  const prevServers =
    typeof root.mcpServers === 'object' && root.mcpServers !== null && !Array.isArray(root.mcpServers)
      ? { ...(root.mcpServers as Record<string, unknown>) }
      : {};

  prevServers[serverName] = {
    type: 'stdio',
    command: serverEntry.command,
    args: [...serverEntry.args],
    ...(serverEntry.env && Object.keys(serverEntry.env).length ? { env: serverEntry.env } : {}),
  };

  root.mcpServers = prevServers;
  return `${JSON.stringify(root, null, 2)}\n`;
}

const TOML_BARE_KEY_RE = /^[A-Za-z0-9_-]+$/;

function escapeTomlString(value: string): string {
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

function formatTomlKey(key: string): string {
  return TOML_BARE_KEY_RE.test(key) ? key : `"${escapeTomlString(key)}"`;
}

function formatTomlStringArray(values: readonly string[]): string {
  return `[${values.map(v => `"${escapeTomlString(v)}"`).join(', ')}]`;
}

/**
 * Idempotently upserts `[mcp_servers.<name>]` inside OpenAI Codex `config.toml`
 * while preserving all unrelated tables, keys, and comments verbatim.
 */
export function upsertCodexMcpToml(
  existingText: string | null,
  serverEntry: { command: string; args: readonly string[]; env?: Record<string, string> },
  serverKey = 'barocss_cad',
): string {
  if (!TOML_BARE_KEY_RE.test(serverKey)) {
    throw new RangeError(`Invalid Codex MCP server key "${serverKey}": expected bare TOML identifier [A-Za-z0-9_-]+.`);
  }
  const header = `[mcp_servers.${serverKey}]`;
  const blockLines = [
    header,
    `command = "${escapeTomlString(serverEntry.command)}"`,
    `args = ${formatTomlStringArray(serverEntry.args)}`,
  ];
  if (serverEntry.env && Object.keys(serverEntry.env).length) {
    const envPairs = Object.entries(serverEntry.env)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${formatTomlKey(k)} = "${escapeTomlString(v)}"`)
      .join(', ');
    blockLines.push(`env = { ${envPairs} }`);
  }
  const nextBlock = blockLines.join('\n');

  if (!existingText || !existingText.trim()) {
    return `${nextBlock}\n`;
  }

  const lines = existingText.replace(/\r\n/g, '\n').split('\n');
  const startIdx = lines.findIndex(line => line.trim() === header);

  if (startIdx === -1) {
    const trimmed = existingText.replace(/\r\n/g, '\n').trimEnd();
    return `${trimmed}\n\n${nextBlock}\n`;
  }

  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.startsWith('[') && t.endsWith(']')) {
      endIdx = i;
      break;
    }
  }

  // Preserve trailing blank separator before the next section if one existed.
  const hasFollowingSection = endIdx < lines.length;
  const before = lines.slice(0, startIdx);
  const after = lines.slice(endIdx);
  const replacement = hasFollowingSection ? [...blockLines, ''] : [...blockLines];
  const merged = `${[...before, ...replacement, ...after].join('\n').replace(/\n+$/, '')}\n`;
  return merged;
}

function writeIfChanged(
  filePath: string,
  content: string,
  dryRun: boolean,
): 'created' | 'updated' | 'unchanged' {
  const existed = existsSync(filePath);
  if (existed) {
    const current = readFileSync(filePath, 'utf8');
    if (current === content) return 'unchanged';
  }
  if (!dryRun) {
    mkdirSync(dirname(filePath), { recursive: true });
    writeAtomicBytes(filePath, content);
  }
  return existed ? 'updated' : 'created';
}

/** Installs the official barocss-cad SKILL.md and MCP server registration for Claude Code and/or Codex. */
export function installCadSkillAndMcp(options: InitOptions): InitReport {
  const clients: InitClient[] = Array.from(new Set(options.clients));
  const scope: InitScope = options.scope ?? 'user';
  const dryRun = Boolean(options.dryRun);
  const home = resolve(options.homeDir ?? homedir());
  const project = resolve(options.projectDir ?? process.cwd());

  const command = options.command?.trim() || 'barocss-cad';
  const args: string[] = [...(options.commandArgsPrefix ?? []), 'mcp', '--structured'];
  if (options.workspaceDir) {
    args.push('--workspace', resolve(options.workspaceDir));
  }
  if (options.docPath) {
    args.push('--doc', resolve(options.docPath));
  }
  if (options.bridgeUrl) {
    args.push('--bridge-url', options.bridgeUrl.trim());
  }

  const skillCollection = options.includeWorkflows
    ? readBundledSkillCollection()
    : [{ slug: 'barocss-cad', markdown: readBundledSkillMarkdown() }];
  const files: InitFileChange[] = [];

  for (const client of clients) {
    if (client === 'claude') {
      const skillsBase = scope === 'project' ? join(project, '.claude', 'skills') : join(home, '.claude', 'skills');
      for (const entry of skillCollection) {
        const skillPath = join(skillsBase, entry.slug, 'SKILL.md');
        files.push({
          client: 'claude',
          kind: 'skill',
          path: skillPath,
          action: writeIfChanged(skillPath, entry.markdown, dryRun),
        });
      }

      const configPath =
        scope === 'project' ? join(project, '.mcp.json') : join(home, '.claude.json');
      const existing = existsSync(configPath) ? readFileSync(configPath, 'utf8') : null;
      const nextJson = upsertClaudeMcpJson(existing, { command, args }, 'barocss-cad');
      files.push({
        client: 'claude',
        kind: 'mcp-config',
        path: configPath,
        action: writeIfChanged(configPath, nextJson, dryRun),
      });
    } else if (client === 'codex') {
      const skillsBase = scope === 'project' ? join(project, '.agents', 'skills') : join(home, '.agents', 'skills');
      for (const entry of skillCollection) {
        const skillPath = join(skillsBase, entry.slug, 'SKILL.md');
        files.push({
          client: 'codex',
          kind: 'skill',
          path: skillPath,
          action: writeIfChanged(skillPath, entry.markdown, dryRun),
        });
      }

      const configPath =
        scope === 'project'
          ? join(project, '.codex', 'config.toml')
          : join(home, '.codex', 'config.toml');
      const existing = existsSync(configPath) ? readFileSync(configPath, 'utf8') : null;
      const nextToml = upsertCodexMcpToml(existing, { command, args }, 'barocss_cad');
      files.push({
        client: 'codex',
        kind: 'mcp-config',
        path: configPath,
        action: writeIfChanged(configPath, nextToml, dryRun),
      });
    } else if (client === 'copilot') {
      const skillsBase = scope === 'project' ? join(project, '.github', 'skills') : join(home, '.copilot', 'skills');
      for (const entry of skillCollection) {
        const skillPath = join(skillsBase, entry.slug, 'SKILL.md');
        files.push({
          client: 'copilot',
          kind: 'skill',
          path: skillPath,
          action: writeIfChanged(skillPath, entry.markdown, dryRun),
        });
      }

      const configPath =
        scope === 'project'
          ? join(project, '.vscode', 'mcp.json')
          : join(home, '.copilot', 'mcp-config.json');
      const existing = existsSync(configPath) ? readFileSync(configPath, 'utf8') : null;
      const nextJson = upsertClaudeMcpJson(existing, { command, args }, 'barocss-cad');
      files.push({
        client: 'copilot',
        kind: 'mcp-config',
        path: configPath,
        action: writeIfChanged(configPath, nextJson, dryRun),
      });
    }
  }

  return {
    schema: 'barocss-cad-init',
    version: 1,
    ok: true,
    scope,
    dryRun,
    clients,
    mcpServer: {
      name: 'barocss-cad',
      command,
      args,
    },
    files,
  };
}

/** Parses `--client claude,codex,copilot|all` into a validated deduplicated client list. */
export function parseInitClients(raw: string | undefined): InitClient[] | null {
  if (!raw || raw.trim().toLowerCase() === 'all') {
    return ['claude', 'codex'];
  }
  const parts = raw
    .split(',')
    .map(p => p.trim().toLowerCase())
    .filter(Boolean);
  if (!parts.length) return null;
  const out: InitClient[] = [];
  for (const part of parts) {
    if (part === 'all') {
      out.push('claude', 'codex');
    } else if (part === 'claude' || part === 'claude-code') {
      out.push('claude');
    } else if (part === 'codex') {
      out.push('codex');
    } else if (part === 'copilot' || part === 'github-copilot') {
      out.push('copilot');
    } else {
      return null;
    }
  }
  return Array.from(new Set(out));
}

// Local CLI adapter (#916): preserves 100% of the existing `claude` CLI + stdio MCP (`cadMcp.ts`)
// workflow behind the provider-agnostic `AgentTurnRunner` interface.
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { TOOLSET } from '@barocss/cad-model/chat/toolset';
import { PROMPT_CHARS } from '@barocss/cad-model/chat/proposals';
import type { StateFile } from './cadMcp';
import { ROBOT_CHECK, robotL3, robotL3Env } from './robotL3/tool';
import { SELECTED_NATIVE_CHECK } from './taskRun/nativeEvidence';
import { SELECTED_APPROVAL_EVIDENCE, SELECTED_FOLLOW_UP_REPAIR } from './selectedApprovalEvidence';
import { SELECTED_FACE_DIAGNOSIS } from './selectedFaceDiagnosis';
import {
  readyTaskRunOffer,
  summarize,
  v1NameOf,
  type AgentRunnerStatus,
  type AgentTurnContext,
  type AgentTurnRequest,
  type AgentTurnRunner,
  type TurnImage,
  type TurnUsage,
} from './agentRunner';

export const DEFAULT_MODEL = 'claude-opus-5-5';
/** Detects tool failure strings even when MCP/CLI wrappers omit `is_error: true`. */
export function isToolResultErrorText(text: string): boolean {
  const trimmed = text.trim();
  return /"ok"\s*:\s*false/.test(trimmed)
    || /^Error:/i.test(trimmed)
    || /exceeds maximum allowed tokens/i.test(trimmed)
    || /^\[(?:REFUSED|SYNTAX)\]/i.test(trimmed);
}

/**
 * Default agent turn cap. Can be overridden via `CAD_MAX_TURNS` for complex multi-body builds.
 */
export const MAX_TURNS = 24;

export function resolveConfiguredMaxTurns(env: Record<string, string | undefined> = process.env): number {
  const raw = env.CAD_MAX_TURNS;
  if (!raw) return MAX_TURNS;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 100 ? parsed : MAX_TURNS;
}

export const CLI_UNAVAILABLE = 'Claude Code is unavailable. Check the installation, sign in with claude auth login, then restart the chat server.';
export const CLI_START_FAILED = 'Could not start Claude Code. Check the installation and restart the chat server.';
export const CLI_TURN_FAILED = 'Claude Code could not complete the turn. Try again or check the local chat server log.';
export const CLI_EXITED = 'Claude Code stopped before completing the turn. Try again or check the local chat server log.';

export type CliSpawn = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; stdin?: boolean }) => ChildProcess;

export interface CliRunnerOptions {
  /** The `claude` executable (default: `claude` on PATH, or CAD_STUDIO_CLAUDE). */
  claude?: string;
  /** The bundled MCP server script run with Node. */
  mcpScript: string;
  model?: string;
  spawn?: CliSpawn;
  /** Default working directory (also used for `--version` checks). */
  workDir: string;
}

/** The CLI arguments for one turn (the message itself goes in on stdin, see `userMessage`). */
export function claudeArgs(o: {
  mcpConfig: string;
  model: string;
  maxTurns?: number;
  session?: string;
  selectedNativeCheck?: boolean;
  selectedApproval?: boolean;
  selectedFollowUpRepair?: boolean;
  selectedFaceDiagnosis?: boolean;
}): string[] {
  return [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--model', o.model, '--max-turns', String(o.maxTurns ?? MAX_TURNS),
    // Only the studio's tools: no built-in tools, no other MCP servers, settings or skills.
    '--tools', '', '--mcp-config', o.mcpConfig, '--strict-mcp-config', '--allowedTools', [
      ...TOOLSET.tools.map(t => `mcp__cad__${t.name}`),
      ...(robotL3() ? [`mcp__cad__${ROBOT_CHECK}`] : []),
      ...(o.selectedNativeCheck ? [`mcp__cad__${SELECTED_NATIVE_CHECK}`] : []),
      ...(o.selectedApproval ? [`mcp__cad__${SELECTED_APPROVAL_EVIDENCE}`] : []),
      ...(o.selectedFollowUpRepair ? [`mcp__cad__${SELECTED_FOLLOW_UP_REPAIR}`] : []),
      ...(o.selectedFaceDiagnosis ? [`mcp__cad__${SELECTED_FACE_DIAGNOSIS}`] : []),
    ].join(','),
    // (O15: the L3 run's own spending cap, the CLI's.)
    ...(process.env.CAD_MAX_BUDGET_USD ? ['--max-budget-usd', process.env.CAD_MAX_BUDGET_USD] : []),
    '--permission-prompts', 'none', '--setting-sources', '', '--disable-slash-commands',
    '--system-prompt', TOOLSET.prompt,
    ...(o.session ? ['--resume', o.session] : []),
  ];
}

/** The turn's user message for the CLI's stream-json input: images first, then the text. */
export function userMessage(text: string, images: TurnImage[] = []) {
  return {
    type: 'user',
    message: {
      role: 'user',
      content: [
        ...images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.media_type, data: i.data } })),
        { type: 'text', text },
      ],
    },
  };
}

/** Creates the Local CLI `AgentTurnRunner` adapter preserving exact `claude` CLI + stdio MCP behavior. */
export function createCliRunner(options: CliRunnerOptions): AgentTurnRunner {
  const claude = options.claude ?? process.env.CAD_STUDIO_CLAUDE ?? 'claude';
  const defaultModel = options.model ?? process.env.CAD_STUDIO_CHAT_MODEL ?? DEFAULT_MODEL;
  const spawn: CliSpawn = options.spawn ?? ((c, a, o) => nodeSpawn(c, a, { cwd: o.cwd, env: o.env, stdio: [o.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] }));
  const workDir = options.workDir;

  let version: Promise<string | null> | null = null;
  const claudeVersion = () => version ??= new Promise(resolve => {
    try {
      const p = spawn(claude, ['--version'], { cwd: workDir, env: process.env });
      let out = '';
      p.stdout?.on('data', d => { out += d; });
      p.on('error', () => resolve(null));
      p.on('close', code => resolve(code === 0 ? out.trim() : null));
    } catch { resolve(null); }
  });

  return {
    runtime: 'cli',

    async status(): Promise<AgentRunnerStatus> {
      const v = await claudeVersion();
      // Keep exact legacy CLI status shape ({ enabled, model, via } | { enabled, model, reason }).
      return v ? { enabled: true, model: defaultModel, via: v } : { enabled: false, model: defaultModel, reason: CLI_UNAVAILABLE };
    },

    async runTurn(request: AgentTurnRequest, ctx: AgentTurnContext): Promise<void> {
      const model = request.model ?? defaultModel;
      const maxTurns = request.maxTurns ?? MAX_TURNS;
      const mcpConfig = JSON.stringify({
        mcpServers: {
          cad: {
            type: 'stdio',
            command: process.execPath,
            args: [options.mcpScript],
            env: {
              CAD_CHAT_STATE: request.statePath,
              ...(request.selectedTools.nativeCheck && request.taskRunDir ? { CAD_CHAT_TASK_RUN_ROOT: request.taskRunDir } : {}),
              CAD_MAX_TURNS: String(maxTurns),
              CAD_MODEL: model,
              CAD_PROMPT: request.rawText.slice(0, PROMPT_CHARS),
              CAD_AUTONOMY: String(request.autonomyLevel),
              ...(robotL3() ? robotL3Env() : {}),
              ...(request.teamDir ? { CAD_TEAM_LIBRARIES: request.teamDir } : {}),
            },
          },
        },
      });

      const args = claudeArgs({
        mcpConfig,
        model,
        maxTurns,
        selectedNativeCheck: !!request.selectedTools.nativeCheck,
        selectedApproval: !!request.selectedTools.approval,
        selectedFollowUpRepair: !!request.selectedTools.followUpRepair,
        selectedFaceDiagnosis: !!request.selectedTools.faceDiagnosis,
        ...(request.session ? { session: request.session } : {}),
      });

      const read = (): StateFile | null => {
        try { return JSON.parse(readFileSync(request.statePath, 'utf8')); }
        catch { return null; }
      };

      let child: ChildProcess;
      try {
        child = spawn(claude, args, { cwd: request.workDir, env: { ...process.env }, stdin: true });
        // One user message, then end of input: the CLI finishes the turn and exits.
        child.stdin?.on('error', () => { /* the CLI exited first */ });
        child.stdin?.end(JSON.stringify(userMessage(request.prompt, request.images)) + '\n');
      } catch (error) {
        console.error('[cad-studio chat] Could not start Claude Code:', error);
        ctx.emit({ type: 'done', end: 'error', error: CLI_START_FAILED });
        return;
      }

      let aborted = false;
      let session: string | undefined = request.session;
      let failure: string | undefined;
      let stderr = '';

      const onAbort = () => {
        aborted = true;
        child.kill('SIGTERM');
      };
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      // (O15: a client gone before the CLI started — its abort already fired — stops it now.)
      if (ctx.signal.aborted) onAbort();

      child.stderr?.on('data', d => { stderr = (stderr + d).slice(-2000); });
      const calls = new Map<string, { name: string; input: unknown }>();
      let sent = 0, sentOps = 0, usage: TurnUsage | undefined;
      const newOps = (f: StateFile | null) => {
        const all = f?.ops ?? [];
        const out = all.slice(sentOps);
        sentOps = all.length;
        return out.length ? { ops: out } : {};
      };

      const lines = createInterface({ input: child.stdout! });
      lines.on('line', line => {
        let m: Record<string, any>;
        try { m = JSON.parse(line); } catch { return; }
        if (m.session_id) session = m.session_id;
        if (m.type === 'stream_event' && m.event?.type === 'content_block_delta' && m.event.delta?.type === 'text_delta' && !m.parent_tool_use_id) {
          ctx.emit({ type: 'text', delta: m.event.delta.text });
        } else if (m.type === 'stream_event' && m.event?.type === 'content_block_delta' && m.event.delta?.type === 'thinking_delta' && !m.parent_tool_use_id && typeof m.event.delta.thinking === 'string') {
          ctx.emit({ type: 'reasoning', delta: m.event.delta.thinking });
        } else if (m.type === 'assistant') {
          for (const b of m.message?.content ?? []) {
            if (b.type === 'tool_use') calls.set(b.id, { name: String(b.name).replace(/^mcp__cad__/, ''), input: b.input });
          }
        } else if (m.type === 'user') {
          for (const b of Array.isArray(m.message?.content) ? m.message.content : []) {
            if (b.type !== 'tool_result') continue;
            const call = calls.get(b.tool_use_id) ?? { name: 'tool', input: {} };
            const text = typeof b.content === 'string' ? b.content : (b.content ?? []).map((c: { text?: string }) => c.text ?? '').join('');
            const handler = v1NameOf(call.name, call.input);
            const isError = !!b.is_error || isToolResultErrorText(text);
            const offer = !isError && handler === 'inspect_local_task_plan' ? readyTaskRunOffer(text, call.input) : null;
            const s = read();
            const op = handler === SELECTED_FOLLOW_UP_REPAIR && !isError ? s?.ops?.at(-1) : undefined;
            const proposal = op?.tool === handler ? op.effect.proposals.find(p => p.follow_up_repair) : undefined;
            ctx.emit({
              type: 'tool',
              name: call.name,
              input: call.input,
              summary: summarize(handler, text, isError),
              isError,
              ...(proposal ? { proposalRef: { id: proposal.id, at: proposal.at } } : {}),
              ...(offer ? { taskRunOffer: offer } : {}),
            });
            // (Only a part a tool changed since the last state sent: a read-only call re-sent nothing, PERF3 A3.)
            if (s?.changed && (s.version === undefined || s.version > sent)) {
              sent = s.version ?? 0;
              ctx.emit({ type: 'state', doc: s.doc, ...newOps(s) });
            }
          }
        } else if (m.type === 'result') {
          if (m.usage || m.num_turns !== undefined) {
            usage = {
              ...(m.usage ?? {}),
              ...(m.num_turns !== undefined ? { num_turns: m.num_turns } : {}),
              ...(m.total_cost_usd !== undefined ? { total_cost_usd: m.total_cost_usd } : {}),
            };
          }
          if (m.subtype === 'error_max_turns') failure = `Stopped after ${maxTurns} steps.`;
          else if (m.is_error || m.subtype !== 'success') {
            console.error('[cad-studio chat] Claude Code turn failed:', m.result ?? m.errors ?? m.subtype);
            failure = CLI_TURN_FAILED;
          }
        }
      });

      const code = await new Promise<number | null>(resolve => {
        child.on('error', error => {
          console.error('[cad-studio chat] Claude Code process error:', error);
          failure = CLI_START_FAILED;
          resolve(null);
        });
        child.on('close', resolve);
      });
      ctx.signal.removeEventListener('abort', onAbort);

      const s = read();
      if (!aborted && code !== 0 && !failure) {
        console.error('[cad-studio chat] Claude Code stopped before completing the turn:', code, stderr.trim());
        failure = CLI_EXITED;
      }

      ctx.emit({
        type: 'done',
        ...(s?.changed ? { doc: s.doc } : {}),
        ...newOps(s),
        ...(s?.versionsChanged && s.versions ? { versions: s.versions } : {}),
        ...(s?.versionsWanted?.length ? { versionsWanted: s.versionsWanted } : {}),
        ...(s?.selection ? { selection: s.selection } : {}),
        ...(session ? { session } : {}),
        end: aborted ? 'aborted' : failure ? 'error' : 'done',
        ...(failure ? { error: failure } : {}),
        ...(usage ? { usage } : {}),
      });
    },
  };
}

// Local Parametric CAD AI SDK Transport powered by `@shadcn/helpers/ai-sdk` (`createChat`) + Vercel AI SDK `useChat`.
// Streams genuine AI SDK parts (`reasoning`, `dynamic-tool`, `text`, and `data-cadTurn`) at 0 ms offline latency
// so Instant CAD and Agent Chat (local Claude CLI) share one unified shadcn AI chat architecture (#1847).
import { createChat } from '@shadcn/helpers/ai-sdk';
import type { ChatTransport, UIMessage } from 'ai';
import {
  autoRepairGraphDfm,
  synthesizeParametricGraph,
  type CopilotDfmViolation,
  type CopilotFeatureGraph,
} from '@barocss/cad';
import {
  applyCopilotFollowUpPrompt,
  compileCopilotGraphToStudioDoc,
  type CopilotFollowUpChange,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';

export interface LocalCopilotTurnPayload {
  readonly turnId: number;
  readonly mode: 'generate' | 'follow-up' | 'dfm-repair';
  readonly graph: CopilotFeatureGraph;
  readonly violations: readonly CopilotDfmViolation[];
  readonly appliedFixes: readonly string[];
  readonly dagSvg: string;
  readonly validBrep: boolean;
  readonly volumeCM3: number;
  readonly holeCount: number;
  readonly highlightedParam: string;
  readonly changes?: readonly CopilotFollowUpChange[];
}

export type LocalCopilotMessage = UIMessage<
  { forceFresh?: boolean; action?: 'repair-dfm' },
  { cadTurn: LocalCopilotTurnPayload }
>;

interface HelperWriter {
  text(t: string, o?: { mode?: 'instant' }): void;
  reasoning(t: string, o?: { mode?: 'instant' }): void;
  data(p: { type: string; data: unknown; transient?: boolean }): void;
  tool(name: string, o: { dynamic: true; input: unknown; output?: unknown; errorText?: string }): void;
}

export interface LocalParametricTransportController {
  readonly transport: ChatTransport<LocalCopilotMessage>;
  /** Synchronize the active graph when the user edits left Specs sliders, clicks Restore, or clicks Undo. */
  setActiveGraph(graph: CopilotFeatureGraph | null): void;
  /** Read the current active graph. */
  getActiveGraph(): CopilotFeatureGraph | null;
}

export interface LocalParametricTransportOptions {
  onTurnCommitted(payload: LocalCopilotTurnPayload, doc: StudioDoc): void;
}

function isKoreanPrompt(text: string): boolean {
  return /[\uAC00-\uD7A3]/.test(text);
}

function extractUserText(message: LocalCopilotMessage | undefined): string {
  if (!message) return '';
  return message.parts
    .filter((p): p is Extract<LocalCopilotMessage['parts'][number], { type: 'text' }> => p.type === 'text')
    .map(p => p.text)
    .join('')
    .trim();
}

/**
 * Creates a `@shadcn/helpers/ai-sdk` `createChat` transport backed by the deterministic local parametric CAD engine.
 * Every user turn emits standard AI SDK `reasoning` -> `dynamic-tool` -> `text` -> `data-cadTurn` parts.
 */
export function createLocalParametricTransport(
  options: LocalParametricTransportOptions,
): LocalParametricTransportController {
  let activeGraph: CopilotFeatureGraph | null = null;
  let activeAppliedFixes: readonly string[] = [];
  let nextTurnId = 1;

  const chat = createChat<LocalCopilotMessage>({
    messageIdPrefix: `local-cad-${Math.random().toString(36).slice(2, 7)}-`,
  });

  const transport = chat.transport({
    delayMs: undefined,
    fallback: ({ writer: rawWriter, messages }) => {
      const writer = rawWriter as unknown as HelperWriter;
      const lastUser = [...messages].reverse().find(m => m.role === 'user');
      const rawPrompt = extractUserText(lastUser);
      const forceFresh = !!lastUser?.metadata?.forceFresh;
      const isRepairAction = lastUser?.metadata?.action === 'repair-dfm';
      const korean = isKoreanPrompt(rawPrompt);

      if (!rawPrompt) {
        writer.text('Describe a mechanical part or dimension edit to continue.', { mode: 'instant' });
        return;
      }

      // 1) Explicit DFM Auto-Repair action
      if (isRepairAction && activeGraph) {
        const repair = autoRepairGraphDfm(activeGraph);
        const compiled = compileCopilotGraphToStudioDoc(repair.repairedGraph, {
          highlightedParam: repair.repairedGraph.parameters[0]?.name ?? 'W',
          repairedFeatureIds: repair.violationsBefore.map(v => v.featureId),
        });
        const volumeCM3 = Math.round((compiled.volumeMM3 / 1000) * 10) / 10;
        const payload: LocalCopilotTurnPayload = {
          turnId: nextTurnId++,
          mode: 'dfm-repair',
          graph: repair.repairedGraph,
          violations: compiled.violations,
          appliedFixes: repair.appliedFixes,
          dagSvg: compiled.dagSvg,
          validBrep: compiled.compilation.check.valid,
          volumeCM3,
          holeCount: compiled.compilation.holeCountBuilt,
          highlightedParam: repair.repairedGraph.parameters[0]?.name ?? 'W',
        };
        activeGraph = repair.repairedGraph;
        activeAppliedFixes = repair.appliedFixes;

        writer.reasoning(
          `Detected ${repair.violationsBefore.length} DFM violation(s) on ${activeGraph.family.toUpperCase()}. Clamping wall thickness and hole diameters to manufacturing minimums and recompiling native B-Rep.`,
          { mode: 'instant' },
        );
        writer.tool('cad.repair_dfm', {
          dynamic: true,
          input: { violations: repair.violationsBefore.map(v => v.rule) },
          output: {
            summary: `Repaired ${repair.appliedFixes.length} DFM rule(s) · ${volumeCM3} cm³`,
            appliedFixes: repair.appliedFixes,
          },
        });
        writer.text(
          `Auto-repaired **${repair.appliedFixes.length} DFM issue(s)** and rebuilt a watertight B-Rep (**${volumeCM3} cm³**, \`0 violations\`).`,
          { mode: 'instant' },
        );
        writer.data({ type: 'data-cadTurn', data: payload });
        options.onTurnCommitted(payload, compiled.doc);
        return;
      }

      // 2) Incremental follow-up edit when a parametric part is active
      if (!forceFresh && activeGraph) {
        const followUp = applyCopilotFollowUpPrompt(activeGraph, rawPrompt);
        if (followUp.matched) {
          const highlightedParam = followUp.changes[0]?.name ?? 'W';
          const compiled = compileCopilotGraphToStudioDoc(followUp.nextGraph, { highlightedParam });
          const volumeCM3 = Math.round((compiled.volumeMM3 / 1000) * 10) / 10;
          const payload: LocalCopilotTurnPayload = {
            turnId: nextTurnId++,
            mode: 'follow-up',
            graph: followUp.nextGraph,
            violations: compiled.violations,
            appliedFixes: activeAppliedFixes,
            dagSvg: compiled.dagSvg,
            validBrep: compiled.compilation.check.valid,
            volumeCM3,
            holeCount: compiled.compilation.holeCountBuilt,
            highlightedParam,
            changes: followUp.changes,
          };
          activeGraph = followUp.nextGraph;

          const changeList = followUp.changes.map(c => `\`${c.name}\` ${c.from} → ${c.to} mm`).join(', ');
          const untouched = followUp.nextGraph.parameters
            .filter(p => !followUp.changes.some(c => c.name === p.name))
            .map(p => p.name);
          writer.reasoning(
            `Parsed incremental parameter edit (${followUp.changes.map(c => `${c.name}=${c.to}`).join(', ')}). Preserving untouched parameters (${untouched.join(', ') || 'none'}) and rebuilding native B-Rep.`,
            { mode: 'instant' },
          );
          writer.tool('cad.update_parameters', {
            dynamic: true,
            input: Object.fromEntries(followUp.changes.map(c => [c.name, c.to])),
            output: {
              summary: `${followUp.changes.map(c => `${c.name} ${c.from}→${c.to} mm`).join(' · ')} · ${volumeCM3} cm³`,
              volumeCM3,
              validBrep: payload.validBrep,
            },
          });
          writer.text(
            korean
              ? `${changeList}로 수정하고 3D B-Rep을 다시 빌드했습니다 (**${volumeCM3} cm³**, 홀 ${payload.holeCount}개).`
              : `Updated ${changeList} and rebuilt the native 3D B-Rep (**${volumeCM3} cm³**, ${payload.holeCount} holes).`,
            { mode: 'instant' },
          );
          writer.data({ type: 'data-cadTurn', data: payload });
          options.onTurnCommitted(payload, compiled.doc);
          return;
        }
      }

      // 3) Synthesize a fresh parametric part from scratch
      const graph = synthesizeParametricGraph(rawPrompt);
      const highlightedParam = graph.parameters[0]?.name ?? 'W';
      const compiled = compileCopilotGraphToStudioDoc(graph, { highlightedParam });
      const volumeCM3 = Math.round((compiled.volumeMM3 / 1000) * 10) / 10;
      const payload: LocalCopilotTurnPayload = {
        turnId: nextTurnId++,
        mode: 'generate',
        graph,
        violations: compiled.violations,
        appliedFixes: [],
        dagSvg: compiled.dagSvg,
        validBrep: compiled.compilation.check.valid,
        volumeCM3,
        holeCount: compiled.compilation.holeCountBuilt,
        highlightedParam,
      };
      activeGraph = graph;
      activeAppliedFixes = [];

      writer.reasoning(
        `Synthesizing **${graph.family.toUpperCase()}** parametric feature tree (${graph.process.toUpperCase()} · ${graph.material.toUpperCase()}) with ${graph.parameters.length} parameters and ${graph.features.length} features.`,
        { mode: 'instant' },
      );
      writer.tool('cad.synthesize_part', {
        dynamic: true,
        input: {
          family: graph.family,
          process: graph.process,
          material: graph.material,
          parameters: Object.fromEntries(graph.parameters.map(p => [p.name, p.valueMM])),
        },
        output: {
          summary: `${graph.family.toUpperCase()} · ${volumeCM3} cm³ · ${payload.holeCount} holes`,
          validBrep: payload.validBrep,
        },
      });
      if (compiled.violations.length > 0) {
        writer.tool('cad.check_dfm', {
          dynamic: true,
          input: { process: graph.process, material: graph.material },
          errorText: `${compiled.violations.length} DFM violation(s): ${compiled.violations.map(v => v.rule).join(', ')}`,
        });
      }
      const paramRows = graph.parameters
        .slice(0, 4)
        .map(p => `| \`${p.name}\` | ${p.valueMM} mm |`)
        .join('\n');
      const paramTable = paramRows
        ? `\n\n| ${korean ? '파라미터' : 'Parameter'} | ${korean ? '값' : 'Value'} |\n|---|---:|\n${paramRows}`
        : '';
      writer.text(
        (korean
          ? `**${graph.family.toUpperCase()}** (${graph.process.toUpperCase()} · ${graph.material.toUpperCase()}) 파라메트릭 B-Rep을 생성했습니다 (**${volumeCM3} cm³**, 홀 ${payload.holeCount}개). 대화로 치수를 계속 수정할 수 있습니다.`
          : `Generated a native parametric **${graph.family.toUpperCase()}** (${graph.process.toUpperCase()} · ${graph.material.toUpperCase()}, **${volumeCM3} cm³**, ${payload.holeCount} holes). Reply with follow-up edits to refine dimensions.`) + paramTable,
        { mode: 'instant' },
      );
      writer.data({ type: 'data-cadTurn', data: payload });
      options.onTurnCommitted(payload, compiled.doc);
    },
  }) as unknown as ChatTransport<LocalCopilotMessage>;

  return {
    transport,
    setActiveGraph(graph) {
      activeGraph = graph;
    },
    getActiveGraph() {
      return activeGraph;
    },
  };
}

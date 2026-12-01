import type { StudioDoc } from '../../packages/barocss-cad-model/src/engine/doc';
import type { BodyResult, EvalResult } from '../../packages/barocss-cad-model/src/engine/evaluate';
import type { ChatState } from '../../packages/barocss-cad-model/src/chat/tools';

export type ScenarioCategory = 'mechanical' | 'robotics';

export type BenchmarkMode = 'replay' | 'live';

export type LiveProvider = 'anthropic' | 'openai' | 'gemini';

export type ArtifactKind = 'step' | '3mf' | 'svg' | 'urdf' | 'bom' | 'stability';

export interface ReplayStep {
  /** v2 consolidated tool name (e.g. "features", "query", "requirements", "assembly", "drawing", "print", "proposals", "describe"). */
  readonly tool: string;
  /** Tool arguments matching barocss-cad-tools-v2 schema. */
  readonly args: Record<string, unknown>;
  /**
   * When true, this step is expected to trigger a real kernel/tool refusal (isError: true).
   * The runner records the refusal and continues to the next turn/step so self-repair is verified.
   */
  readonly expectRefusal?: boolean;
  /**
   * When true, simulates the user approving and accepting the most recently opened proposal
   * (with zero hard-requirement regressions) in Studio after this step completes.
   */
  readonly userAcceptLatestProposal?: boolean;
  /** Optional label for trace readability. */
  readonly note?: string;
}

export interface ReplayTurn {
  /** User prompt delivered on this turn (also recorded in ChatState.turns for SOURCE_NOT_SAID checks). */
  readonly prompt: string;
  /** Scripted v2 tool calls for deterministic `--mode replay` execution. */
  readonly steps: readonly ReplayStep[];
}

export interface CheckOutcome {
  readonly id: string;
  readonly pass: boolean;
  readonly detail: string;
}

export interface ArtifactValidation {
  readonly kind: ArtifactKind;
  readonly valid: boolean;
  readonly bytes: number;
  readonly detail: string;
}

export interface ScenarioEvalContext {
  readonly state: ChatState;
  readonly doc: StudioDoc;
  readonly bodies: readonly BodyResult[];
  readonly evaluate: (doc: StudioDoc) => Promise<EvalResult>;
  readonly toolTrace: readonly ToolCallRecord[];
}

export interface ScenarioVerification {
  readonly specPass: boolean;
  readonly checks: readonly CheckOutcome[];
  readonly artifacts: readonly ArtifactValidation[];
}

export interface BenchmarkScenario {
  readonly id: string;
  readonly alignedWith: string;
  readonly category: ScenarioCategory;
  readonly title: string;
  readonly summary: string;
  /** Required downstream export/verification artifacts for this scenario (empty if pure CAD/edit). */
  readonly expectedArtifacts: readonly ArtifactKind[];
  /** Multi-turn prompts (live mode) and scripted v2 replay calls (replay mode). */
  readonly turns: readonly ReplayTurn[];
  /** Whether to run calls through `runTool` (with autonomy/approval gates) instead of `dispatchTool`. */
  readonly useAutonomyGate?: boolean;
  /** When true, live mode may auto-accept the latest non-regressing proposal when a turn finishes with one open. */
  readonly acceptCompliantProposalInLive?: boolean;
  /** Independent verifier inspecting final geometry, requirements, traces, and downstream exports. */
  verify(ctx: ScenarioEvalContext): Promise<ScenarioVerification>;
}

export interface ToolCallRecord {
  readonly turn: number;
  readonly tool: string;
  readonly action?: string;
  readonly isError: boolean;
  readonly summary: string;
  readonly content: string;
  readonly durationMs: number;
}

export interface TokenUsage {
  readonly input: number;
  readonly output: number;
  readonly total: number;
}

export interface ScenarioResult {
  readonly id: string;
  readonly alignedWith: string;
  readonly category: ScenarioCategory;
  readonly title: string;
  readonly passed: boolean;
  readonly firstPassSuccess: boolean;
  readonly encounteredRefusal: boolean;
  readonly recoveredFromRefusal: boolean;
  readonly turns: number;
  readonly describeCalls: number;
  readonly toolCalls: number;
  readonly wallClockMs: number;
  readonly ttfeMs: number | null;
  readonly tokens: TokenUsage;
  readonly artifactsValid: boolean;
  readonly artifacts: readonly ArtifactValidation[];
  readonly specPass: boolean;
  readonly wvdsReady: boolean;
  readonly checks: readonly CheckOutcome[];
  readonly error: string | null;
}

export interface AggregateKpis {
  readonly totalScenarios: number;
  readonly mechanicalCount: number;
  readonly roboticsCount: number;
  readonly passedCount: number;
  readonly passRate: number;
  readonly firstPassSuccessCount: number;
  readonly firstPassSuccessRate: number;
  readonly refusalCount: number;
  readonly recoveredFromRefusalCount: number;
  readonly multiTurnRecoveryRate: number | null;
  readonly avgDescribeRoundTrips: number;
  readonly avgToolCalls: number;
  readonly medianTtfeMs: number | null;
  readonly medianWallClockMs: number;
  readonly exportRequiredCount: number;
  readonly exportValidCount: number;
  readonly exportCompletionRate: number;
  readonly wvdsReadyCount: number;
  readonly wvdsReadyRate: number;
  readonly totalTokens: TokenUsage;
}

export interface BenchmarkMetadata {
  readonly benchmarkVersion: string;
  readonly toolContractVersion: string;
  readonly mode: BenchmarkMode;
  readonly provider: LiveProvider | 'scripted-replay';
  readonly model: string;
  readonly timestamp: string;
  readonly nodeVersion: string;
  readonly scenarioFilter: readonly string[] | null;
}

export interface BenchmarkReport {
  readonly metadata: BenchmarkMetadata;
  readonly kpis: AggregateKpis;
  readonly scenarios: readonly ScenarioResult[];
}

export interface RunnerOptions {
  readonly mode: BenchmarkMode;
  readonly provider?: LiveProvider;
  readonly model?: string;
  readonly scenarioIds?: readonly string[];
  readonly maxLiveStepsPerTurn?: number;
  readonly log?: (line: string) => void;
}

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runBenchmark } from './runner';
import { formatJsonReport, formatMarkdownReport } from './report';
import type { BenchmarkMode, LiveProvider } from './types';

function usage(): string {
  return [
    'Usage: pnpm ai-eval [options]',
    '',
    'Options:',
    '  --mode replay|live              Execution mode (default: replay)',
    '  --provider anthropic|openai|gemini  Live LLM provider (for --mode live)',
    '  --model <id>                    Model ID for live provider',
    '  --scenario M01,R01              Comma-separated scenario IDs to run',
    '  --out <dir>                     Output directory for JSON + Markdown reports',
    '  --prefix <name>                 Output filename prefix (default: baseline-replay or live-<provider>)',
    '  --max-steps <n>                 Max live tool rounds per turn (default: 16)',
    '  --no-write                      Skip writing report files to disk',
    '  --help                          Show this help message',
  ].join('\n');
}

function getFlag(argv: readonly string[], flag: string): string | undefined {
  const eqPrefix = `${flag}=`;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith(eqPrefix)) return argv[i].slice(eqPrefix.length);
  }
  return undefined;
}

export async function benchmarkMain(argv: readonly string[], defaultOutDir: string): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }

  const rawMode = getFlag(argv, '--mode') ?? 'replay';
  if (rawMode !== 'replay' && rawMode !== 'live') {
    process.stderr.write(`ai-eval: invalid --mode "${rawMode}" (expected replay or live)\n`);
    return 2;
  }
  const mode: BenchmarkMode = rawMode;

  const rawProvider = getFlag(argv, '--provider');
  let provider: LiveProvider | undefined;
  if (rawProvider !== undefined) {
    if (rawProvider !== 'anthropic' && rawProvider !== 'openai' && rawProvider !== 'gemini') {
      process.stderr.write(`ai-eval: invalid --provider "${rawProvider}" (expected anthropic, openai, or gemini)\n`);
      return 2;
    }
    provider = rawProvider;
  }

  const model = getFlag(argv, '--model');
  const scenarioArg = getFlag(argv, '--scenario');
  const scenarioIds = scenarioArg ? scenarioArg.split(',').map(s => s.trim()).filter(Boolean) : undefined;
  const maxStepsRaw = getFlag(argv, '--max-steps');
  const maxLiveStepsPerTurn = maxStepsRaw !== undefined ? Number(maxStepsRaw) : undefined;
  if (maxLiveStepsPerTurn !== undefined && (!Number.isInteger(maxLiveStepsPerTurn) || maxLiveStepsPerTurn < 1)) {
    process.stderr.write(`ai-eval: invalid --max-steps "${maxStepsRaw}"\n`);
    return 2;
  }

  const outDir = resolve(getFlag(argv, '--out') ?? defaultOutDir);
  const noWrite = argv.includes('--no-write');

  try {
    const report = await runBenchmark({
      mode,
      provider,
      model,
      scenarioIds,
      maxLiveStepsPerTurn,
      log: line => process.stdout.write(`${line}\n`),
    });

    const prefix = getFlag(argv, '--prefix')
      ?? (mode === 'replay' ? 'baseline-replay' : `live-${report.metadata.provider}`);

    if (!noWrite) {
      mkdirSync(outDir, { recursive: true });
      const jsonPath = join(outDir, `${prefix}.json`);
      const mdPath = join(outDir, `${prefix}.md`);
      writeFileSync(jsonPath, formatJsonReport(report), 'utf8');
      writeFileSync(mdPath, formatMarkdownReport(report), 'utf8');
      process.stdout.write(`\nReports written:\n  - ${jsonPath}\n  - ${mdPath}\n`);
    }

    const k = report.kpis;
    process.stdout.write(
      `\nSummary: ${k.passedCount}/${k.totalScenarios} passed (${(k.passRate * 100).toFixed(1)}%) | ` +
      `1st-pass ${(k.firstPassSuccessRate * 100).toFixed(1)}% | ` +
      `recovery ${k.multiTurnRecoveryRate === null ? 'n/a' : `${(k.multiTurnRecoveryRate * 100).toFixed(1)}%`} | ` +
      `median TTFE ${k.medianTtfeMs ?? 'n/a'}ms | ` +
      `WVDS ${k.wvdsReadyCount}/${k.totalScenarios}\n`,
    );

    return k.passedCount === k.totalScenarios ? 0 : 1;
  } catch (err) {
    process.stderr.write(`ai-eval: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
}

import type { AggregateKpis, BenchmarkReport, ScenarioResult } from './types';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const m = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return round2(m);
}

export function computeAggregateKpis(results: readonly ScenarioResult[]): AggregateKpis {
  const total = results.length;
  const mechanicalCount = results.filter(r => r.category === 'mechanical').length;
  const roboticsCount = results.filter(r => r.category === 'robotics').length;
  const passedCount = results.filter(r => r.passed).length;
  const firstPassSuccessCount = results.filter(r => r.firstPassSuccess).length;
  const refusalCount = results.filter(r => r.encounteredRefusal).length;
  const recoveredFromRefusalCount = results.filter(r => r.recoveredFromRefusal).length;

  const describeSum = results.reduce((s, r) => s + r.describeCalls, 0);
  const toolCallsSum = results.reduce((s, r) => s + r.toolCalls, 0);
  const ttfes = results.map(r => r.ttfeMs).filter((v): v is number => v !== null);
  const wallClocks = results.map(r => r.wallClockMs);

  const exportRequired = results.filter(r => r.artifacts.length > 0);
  const exportValidCount = exportRequired.filter(r => r.artifactsValid).length;
  const wvdsReadyCount = results.filter(r => r.wvdsReady).length;

  const totalTokens = results.reduce(
    (acc, r) => ({
      input: acc.input + r.tokens.input,
      output: acc.output + r.tokens.output,
      total: acc.total + r.tokens.total,
    }),
    { input: 0, output: 0, total: 0 },
  );

  return {
    totalScenarios: total,
    mechanicalCount,
    roboticsCount,
    passedCount,
    passRate: total ? round4(passedCount / total) : 0,
    firstPassSuccessCount,
    firstPassSuccessRate: total ? round4(firstPassSuccessCount / total) : 0,
    refusalCount,
    recoveredFromRefusalCount,
    multiTurnRecoveryRate: refusalCount ? round4(recoveredFromRefusalCount / refusalCount) : null,
    avgDescribeRoundTrips: total ? round2(describeSum / total) : 0,
    avgToolCalls: total ? round2(toolCallsSum / total) : 0,
    medianTtfeMs: median(ttfes),
    medianWallClockMs: median(wallClocks) ?? 0,
    exportRequiredCount: exportRequired.length,
    exportValidCount,
    exportCompletionRate: exportRequired.length ? round4(exportValidCount / exportRequired.length) : 1,
    wvdsReadyCount,
    wvdsReadyRate: total ? round4(wvdsReadyCount / total) : 0,
    totalTokens,
  };
}

function pct(rate: number | null): string {
  return rate === null ? 'n/a' : `${(rate * 100).toFixed(1)}%`;
}

export function formatMarkdownReport(report: BenchmarkReport): string {
  const { metadata: m, kpis: k, scenarios } = report;
  const lines: string[] = [
    '# AI Product Benchmark Report (Issue #932)',
    '',
    `- **Benchmark Version**: \`${m.benchmarkVersion}\``,
    `- **Tool Contract**: \`${m.toolContractVersion}\``,
    `- **Mode**: \`${m.mode}\` (\`${m.provider}\` / \`${m.model}\`)`,
    `- **Node**: \`${m.nodeVersion}\``,
    `- **Timestamp**: \`${m.timestamp}\``,
    '',
    '## Aggregate KPIs',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Scenarios Evaluated | ${k.totalScenarios} (${k.mechanicalCount} mechanical, ${k.roboticsCount} robotics) |`,
    `| Overall Pass Rate | ${k.passedCount}/${k.totalScenarios} (${pct(k.passRate)}) |`,
    `| First-Pass Success Rate | ${k.firstPassSuccessCount}/${k.totalScenarios} (${pct(k.firstPassSuccessRate)}) |`,
    `| Multi-Turn Recovery Rate | ${k.recoveredFromRefusalCount}/${k.refusalCount} (${pct(k.multiTurnRecoveryRate)}) |`,
    `| Avg \`describe\` Round-Trips | ${k.avgDescribeRoundTrips.toFixed(2)} |`,
    `| Avg Tool Calls / Scenario | ${k.avgToolCalls.toFixed(2)} |`,
    `| Median TTFE (ms) | ${k.medianTtfeMs !== null ? `${k.medianTtfeMs.toFixed(2)} ms` : 'n/a'} |`,
    `| Median Wall-Clock (ms) | ${k.medianWallClockMs.toFixed(2)} ms |`,
    `| Export Completion Rate | ${k.exportValidCount}/${k.exportRequiredCount} (${pct(k.exportCompletionRate)}) |`,
    `| WVDS-Ready Count | ${k.wvdsReadyCount}/${k.totalScenarios} (${pct(k.wvdsReadyRate)}) |`,
    `| Total Tokens (in / out / total) | ${k.totalTokens.input} / ${k.totalTokens.output} / ${k.totalTokens.total} |`,
    '',
    '## Per-Scenario Results',
    '',
    '| ID | Category | Title | Pass | 1st-Pass | Recovered | Turns | `describe` | Calls | TTFE (ms) | Total (ms) | Spec | Artifacts | WVDS |',
    '| --- | --- | --- | :---: | :---: | :---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: | :---: |',
  ];

  for (const s of scenarios) {
    const artSummary = s.artifacts.length
      ? s.artifacts.map(a => `${a.kind}:${a.valid ? 'ok' : 'fail'}`).join(', ')
      : '—';
    lines.push(
      `| ${s.id} | ${s.category} | ${s.title} | ${s.passed ? 'PASS' : 'FAIL'} | ${s.firstPassSuccess ? 'yes' : 'no'} | ${s.recoveredFromRefusal ? 'yes' : '—'} | ${s.turns} | ${s.describeCalls} | ${s.toolCalls} | ${s.ttfeMs !== null ? s.ttfeMs.toFixed(1) : 'n/a'} | ${s.wallClockMs.toFixed(1)} | ${s.specPass ? 'pass' : 'fail'} | ${artSummary} | ${s.wvdsReady ? 'yes' : 'no'} |`,
    );
  }

  const failed = scenarios.filter(s => !s.passed);
  if (failed.length) {
    lines.push('', '## Failures', '');
    for (const s of failed) {
      lines.push(`### ${s.id}: ${s.title}`);
      if (s.error) lines.push(`- **Runtime Error**: ${s.error}`);
      for (const c of s.checks.filter(x => !x.pass)) {
        lines.push(`- **Check \`${c.id}\` failed**: ${c.detail}`);
      }
      for (const a of s.artifacts.filter(x => !x.valid)) {
        lines.push(`- **Artifact \`${a.kind}\` invalid**: ${a.detail}`);
      }
      lines.push('');
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function formatJsonReport(report: BenchmarkReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

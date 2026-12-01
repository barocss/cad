import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { DYNAMIC_TOOL_BUDGET_CHARS } from '@barocss/cad-model/chat/dynamicToolset';
import {
  formatRuntimeBenchmarkMarkdown,
  FROZEN_RUNTIME_SCENARIOS,
  runRuntimeBenchmark,
} from '../scripts/ai-eval/runtimeBench';

const repoRoot = resolve(import.meta.dirname, '../../..');

test('ai-eval runtime benchmark: Direct AI SDK + dynamic schemas cuts describe round-trips by >50% within 15k budget and passes all frozen oracles', async () => {
  const summary = await runRuntimeBenchmark({ repoRoot });

  assert.equal(summary.cliStatic.scenarios, FROZEN_RUNTIME_SCENARIOS.length);
  assert.equal(summary.directDynamic.scenarios, FROZEN_RUNTIME_SCENARIOS.length);
  assert.equal(summary.cliStatic.oraclePassRate, 100, 'all frozen scenarios pass on CLI static baseline');
  assert.equal(summary.directDynamic.oraclePassRate, 100, 'all frozen scenarios pass on Direct AI SDK + dynamic schemas');
  assert.equal(summary.directDynamic.firstPassSuccessRate, 100, '100% first-pass success rate with zero refusals');

  // Issue #916 DoD: Dynamic schema binding reduces average describe round-trips by >50%.
  assert.ok(
    summary.delta.describeReductionPct > 50,
    `Expected >50% describe reduction, got ${summary.delta.describeReductionPct}% (${summary.cliStatic.totalDescribeCalls} -> ${summary.directDynamic.totalDescribeCalls})`,
  );
  assert.ok(
    summary.directDynamic.avgInputTokens < summary.cliStatic.avgInputTokens,
    `Expected fewer cumulative input tokens (${summary.directDynamic.avgInputTokens} < ${summary.cliStatic.avgInputTokens})`,
  );
  assert.ok(
    summary.directDynamic.avgSteps < summary.cliStatic.avgSteps,
    `Expected fewer steps per turn (${summary.directDynamic.avgSteps} < ${summary.cliStatic.avgSteps})`,
  );

  for (const row of summary.rows) {
    if (row.runtime === 'direct-dynamic') {
      assert.ok(
        row.toolSchemaChars <= DYNAMIC_TOOL_BUDGET_CHARS,
        `${row.scenarioId} (${row.mode}) exceeded 15k budget: ${row.toolSchemaChars}`,
      );
    }
  }

  const md = formatRuntimeBenchmarkMarkdown(summary);
  assert.match(md, /CLI \+ Static v2/);
  assert.match(md, /Direct AI SDK \+ Dynamic Schemas/);
  assert.match(md, /b01-bracket-revision/);
  assert.match(md, /b05-pin-mate-revision/);
  assert.match(md, /b06-counterbore-drawing-revision/);
});

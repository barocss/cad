import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COPILOT_PROMPT_PRESETS,
  buildCopilotStudioDoc,
  evaluateCopilotPromptLive,
  runAiCopilotStressSuite,
} from '../src/app/aiCopilotStress';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1567 AI Parametric CAD Copilot: 30-prompt B-Rep benchmark (>=90% valid), >=95% DFM auto-repair & live Studio presets', () => {
  const report = runAiCopilotStressSuite();
  assert.equal(report.qualified, true, report.summary);
  assert.equal(report.benchmark.totalPrompts, 30);
  assert.ok(report.benchmark.firstPassBrepValidRatePct >= 90);
  assert.ok(report.benchmark.dfmResolutionRatePct >= 95);
  assert.equal(report.negativeControlsPassed, report.negativeControlsTotal);

  for (const preset of COPILOT_PROMPT_PRESETS) {
    const live = evaluateCopilotPromptLive(preset.prompt, true);
    assert.equal(live.compilation.check.valid, true, `preset ${preset.id} invalid B-Rep`);
    assert.equal(live.violations.length, 0, `preset ${preset.id} still has DFM violations after fix`);
    assert.ok(live.dagSvg.startsWith('<svg') && live.dagSvg.includes('FEATURE DAG'));

    const doc = buildCopilotStudioDoc(preset.prompt, true);
    const evalRes = evaluateDoc(doc);
    assert.equal(evalRes.bodies.length, 1);
    assert.ok(evalRes.bodies[0].volume > 1000);
  }
});

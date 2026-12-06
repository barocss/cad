import test from 'node:test';
import assert from 'node:assert/strict';
import { autoRepairGraphDfm, synthesizeParametricGraph } from '@barocss/cad';
import { compileCopilotGraphToStudioDoc } from '@barocss/cad-model/app';
import { evaluateDoc } from '@barocss/cad-model/engine';

test('Instant Local Parametric Copilot synthesizes EN/KO prompts, rebuilds on live slider edits & auto-repairs DFM', () => {
  // 1. Korean flange + 608 bearing seat prompt -> valid watertight StudioDoc
  const koGraph = synthesizeParametricGraph('M6 볼트 4개 플랜지, 608 베어링 시트 Ø22 mm CNC 알루미늄');
  const compiled = compileCopilotGraphToStudioDoc(koGraph, { highlightedParam: 'W' });
  assert.equal(compiled.compilation.check.valid, true);
  assert.ok(compiled.compilation.holeCountBuilt >= 5);
  assert.ok(compiled.dagSvg.startsWith('<svg'));
  const evalBase = evaluateDoc(compiled.doc);
  assert.equal(evalBase.ok, true);

  // 2. Live parameter slider edit dynamically updates B-Rep volume
  const widerGraph = {
    ...koGraph,
    parameters: koGraph.parameters.map(p => (p.name === 'W' ? { ...p, valueMM: p.valueMM + 24 } : p)),
  };
  const compiledWider = compileCopilotGraphToStudioDoc(widerGraph, { highlightedParam: 'W' });
  assert.equal(compiledWider.compilation.check.valid, true);
  assert.ok(compiledWider.volumeMM3 > compiled.volumeMM3, `expected ${compiledWider.volumeMM3} > ${compiled.volumeMM3}`);

  // 3. Injection enclosure DFM violation detection + 1-click Auto-Repair
  const rawEnc = synthesizeParametricGraph('80x50x25 mm ABS injection enclosure with 0.6 mm wall and 4 M1 holes');
  const rawOut = compileCopilotGraphToStudioDoc(rawEnc);
  assert.ok(rawOut.violations.length >= 2, 'must detect thin-wall and micro-hole violations');
  const repaired = autoRepairGraphDfm(rawEnc);
  const fixedOut = compileCopilotGraphToStudioDoc(repaired.repairedGraph);
  assert.equal(fixedOut.violations.length, 0);
  assert.equal(fixedOut.compilation.check.valid, true);
});

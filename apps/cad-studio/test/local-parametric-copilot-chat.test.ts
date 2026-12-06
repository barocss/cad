import test from 'node:test';
import assert from 'node:assert/strict';
import { autoRepairGraphDfm, synthesizeParametricGraph } from '@barocss/cad';
import { compileCopilotGraphToStudioDoc } from '@barocss/cad-model/app';
import { evaluateDoc } from '@barocss/cad-model/engine';

test('Instant Local Parametric Copilot emits native parametric feature trees that dynamically rebuild on QuickParameterSliders edits & auto-repair DFM', () => {
  // 1. Korean flange + 608 bearing seat prompt -> native parametric StudioDoc (sketch + extrude + holes, NOT baked base-feature)
  const koGraph = synthesizeParametricGraph('M6 볼트 4개 플랜지, 608 베어링 시트 Ø22 mm CNC 알루미늄');
  const compiled = compileCopilotGraphToStudioDoc(koGraph, { highlightedParam: 'W' });
  assert.equal(compiled.compilation.check.valid, true);
  assert.ok(compiled.doc.nodes.some(n => n.kind === 'sketch'), 'must emit native sketch node');
  assert.ok(compiled.doc.nodes.some(n => n.kind === 'extrude'), 'must emit native extrude node');
  assert.ok(compiled.doc.nodes.some(n => n.kind === 'hole'), 'must emit native hole nodes');
  assert.equal(compiled.doc.nodes.some(n => n.kind === 'base-feature'), false, 'must NOT emit static base-feature');

  const evalBase = evaluateDoc(compiled.doc, 1);
  assert.equal(evalBase.ok, true);
  if (!evalBase.ok) return;
  const baseVol = evalBase.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);

  // 2. Simulate QuickParameterSliders direct doc.parameters mutation (no graph recompile needed!)
  const mutatedDoc = {
    ...compiled.doc,
    parameters: { ...compiled.doc.parameters, W: compiled.doc.parameters.W + 20, H: compiled.doc.parameters.H + 5 },
  };
  const evalMutated = evaluateDoc(mutatedDoc, 2);
  assert.equal(evalMutated.ok, true, 'mutating doc.parameters directly must evaluate cleanly');
  if (!evalMutated.ok) return;
  const mutatedVol = evalMutated.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  assert.ok(mutatedVol > baseVol + 20_000, `expected direct parameter edit volume ${mutatedVol} > ${baseVol}`);

  // 3. Injection enclosure DFM violation detection + 1-click Auto-Repair -> native shelled StudioDoc
  const rawEnc = synthesizeParametricGraph('80x50x25 mm ABS injection enclosure with 0.6 mm wall and 4 M1 holes');
  const rawOut = compileCopilotGraphToStudioDoc(rawEnc);
  assert.ok(rawOut.violations.length >= 2, 'must detect thin-wall and micro-hole violations');
  const repaired = autoRepairGraphDfm(rawEnc);
  const fixedOut = compileCopilotGraphToStudioDoc(repaired.repairedGraph);
  assert.equal(fixedOut.violations.length, 0);
  assert.ok(fixedOut.doc.nodes.some(n => n.kind === 'shell'), 'enclosure must emit native shell feature');
  const evalFixed = evaluateDoc(fixedOut.doc, 3);
  assert.equal(evalFixed.ok, true);
});

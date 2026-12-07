import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import { synthesizeParametricGraph } from '@barocss/cad';
import {
  COPILOT_PROMPT_PRESETS,
  applyCopilotFollowUpPrompt,
  compileCopilotGraphToStudioDoc,
} from '@barocss/cad-model/app';
import { LocalParametricCopilotPane } from '../src/ui/LocalParametricCopilotPane.tsx';

test('#1808 Korean & English follow-up edits update only targeted parameters and preserve BORE_DIA & HOLE_DIA', () => {
  const flangeGraph = synthesizeParametricGraph(COPILOT_PROMPT_PRESETS[0].prompt);
  const initialMap = Object.fromEntries(flangeGraph.parameters.map(p => [p.name, p.valueMM]));
  assert.ok(initialMap.BORE_DIA > 0 && initialMap.HOLE_DIA > 0);

  // Korean multi-parameter follow-up edit from issue #1808 acceptance criteria
  const ko = applyCopilotFollowUpPrompt(flangeGraph, '높이 25mm, 외경 90mm로 수정해줘');
  assert.equal(ko.matched, true);
  if (!ko.matched) return;
  const afterKo = Object.fromEntries(ko.nextGraph.parameters.map(p => [p.name, p.valueMM]));
  assert.equal(afterKo.H, 25);
  assert.equal(afterKo.W, 90);
  assert.equal(afterKo.BORE_DIA, initialMap.BORE_DIA, 'BORE_DIA must remain untouched');
  assert.equal(afterKo.HOLE_DIA, initialMap.HOLE_DIA, 'HOLE_DIA must remain untouched');

  // Relative percentage edit (+10%) and English metric bolt edit (M8)
  const rel = applyCopilotFollowUpPrompt(ko.nextGraph, '높이 +20%, bolt hole M8');
  assert.equal(rel.matched, true);
  if (!rel.matched) return;
  const afterRel = Object.fromEntries(rel.nextGraph.parameters.map(p => [p.name, p.valueMM]));
  assert.equal(afterRel.H, 30);
  assert.equal(afterRel.HOLE_DIA, 9);
  assert.equal(afterRel.W, 90);

  // Full new part specification must NOT hijack as a follow-up edit
  const fresh = applyCopilotFollowUpPrompt(flangeGraph, '80x60x28 mm extruded aluminum finned thermal heatsink with 6 cooling fins');
  assert.equal(fresh.matched, false);
});

test('#1808 Expanded COPILOT_PROMPT_PRESETS (including L-Bracket, Finned Heatsink, Gear Blank) compile to valid native B-Reps', () => {
  assert.ok(COPILOT_PROMPT_PRESETS.length >= 7);
  for (const preset of COPILOT_PROMPT_PRESETS) {
    const graph = synthesizeParametricGraph(preset.prompt);
    const compiled = compileCopilotGraphToStudioDoc(graph);
    assert.ok(compiled.doc.nodes.length >= 2, `Expected native parametric nodes for ${preset.id}`);
    assert.ok(compiled.volumeMM3 > 100, `Expected positive volume for ${preset.id}, got ${compiled.volumeMM3}`);
  }
});

test('#1808 LocalParametricCopilotPane renders conversational chat layout with starter cards and bottom composer (no duplicate sliders)', () => {
  const html = renderToStaticMarkup(
    createElement(LocalParametricCopilotPane, { onCommit: () => {} }),
  );
  assert.match(html, /class="instant-chat-log"/);
  assert.match(html, /Instant CAD Copilot/);
  assert.match(html, /class="instant-starter-grid"/);
  assert.match(html, /class="instant-composer"/);
  assert.match(html, /aria-label="Send CAD prompt"/);
  assert.doesNotMatch(html, /LIVE PARAMETERS \(RELEASE TO REBUILD 3D\)/);
});

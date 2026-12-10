import assert from 'node:assert/strict';
import test from 'node:test';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  CODE_CAD_TEMPLATE_SNIPPETS,
  emitStudioDocCodeCad,
  parseAndDiffCodeCad,
  summarizeCodeCadDiff,
} from '../src/ui/codeCadDslPanelModel';

test('Code-CAD DSL panel model transpiles starterDoc, parses edits with semantic diff, and reports line/col syntax errors', () => {
  const doc = starterDoc();
  const code = emitStudioDocCodeCad(doc);
  assert.ok(code.includes('sketch.rectangle'));
  assert.ok(code.includes('extrude('));

  const roundTrip = parseAndDiffCodeCad(code, doc);
  assert.equal(roundTrip.ok, true);
  if (roundTrip.ok) {
    assert.equal(summarizeCodeCadDiff(roundTrip.diff), 'In sync with viewport');
  }

  // Test template snippet compilation & live geometry evaluation
  const tpl = CODE_CAD_TEMPLATE_SNIPPETS[0];
  const parsedTpl = parseAndDiffCodeCad(tpl.source, doc);
  assert.equal(parsedTpl.ok, true);
  if (parsedTpl.ok) {
    assert.equal(parsedTpl.doc.parameters.L, 80);
    assert.equal(parsedTpl.doc.parameters.T, 10);
    const evalRes = evaluateDoc(parsedTpl.doc, 1, 6, false);
    assert.equal(evalRes.ok, true);

    // Edit parameter L = 80 -> L = 100 and verify semantic diff detects the exact param change
    const modified = tpl.source.replace('param L = 80', 'param L = 100');
    const diffRes = parseAndDiffCodeCad(modified, parsedTpl.doc);
    assert.equal(diffRes.ok, true);
    if (diffRes.ok) {
      assert.equal(diffRes.diff.identical, false);
      assert.equal(diffRes.diff.changedParameters.length, 1);
      assert.equal(diffRes.diff.changedParameters[0].name, 'L');
      assert.equal(diffRes.diff.changedParameters[0].before, 80);
      assert.equal(diffRes.diff.changedParameters[0].after, 100);
      assert.ok(summarizeCodeCadDiff(diffRes.diff).includes('1 param'));
    }
  }

  // Invalid syntax produces structured line/column error
  const bad = parseAndDiffCodeCad('param L = ???\n', doc);
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.equal(bad.line, 1);
    assert.ok(bad.message.length > 0);
  }
});

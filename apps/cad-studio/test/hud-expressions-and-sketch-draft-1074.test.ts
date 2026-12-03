import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { commands } from '@barocss/cad-model/app/commands';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { evaluateNumericExpression, isExpressionText, isExpressionTriggerKey } from '../src/app/mathExpression';
import { createValueStore } from '../src/state/valueStore';
import type { Active } from '../src/app/commandState';
import { Hud } from '../src/ui/Hud';

const studioRoot = resolve(import.meta.dirname, '..');

test('#1074: safe arithmetic & named-parameter expression evaluator handles precedence, params, and invalid input', () => {
  assert.equal(evaluateNumericExpression('50/2'), 25);
  assert.equal(evaluateNumericExpression('= 10 + 2.5'), 12.5);
  assert.equal(evaluateNumericExpression('2 + 3 * 4'), 14);
  assert.equal(evaluateNumericExpression('(2 + 3) * 4'), 20);
  assert.equal(evaluateNumericExpression('-10 + 4'), -6);
  assert.equal(evaluateNumericExpression('w/2', { w: 64 }), 32);
  assert.equal(evaluateNumericExpression('(w - 2 * wall) / 2', { w: 60, wall: 3 }), 27);
  assert.equal(evaluateNumericExpression('w-2', { w: 10 }), 8);

  // Reject invalid / unsafe / zero-division / unknown identifiers
  assert.equal(evaluateNumericExpression(''), null);
  assert.equal(evaluateNumericExpression('10 / 0'), null);
  assert.equal(evaluateNumericExpression('unknown + 5', { w: 10 }), null);
  assert.equal(evaluateNumericExpression('(10 + 2'), null);
  assert.equal(evaluateNumericExpression('process.exit(1)'), null);

  assert.equal(isExpressionTriggerKey('='), true);
  assert.equal(isExpressionTriggerKey('/'), true);
  assert.equal(isExpressionTriggerKey('5'), false);
  assert.equal(isExpressionText('50/2'), true);
  assert.equal(isExpressionText('w + 4'), true);
  assert.equal(isExpressionText('-12.5'), false);
});

test('#1074: Creation HUD hides range essays when valid, shows them when invalid, and surfaces ƒ parameter selector', () => {
  const scaleCmd = commands.find(c => c.id === 'scale')!;
  const docWithParams = { ...emptyDoc(), parameters: { wall: 2.5, height: 24 } };
  const makeHudHtml = (factor: number) => {
    const active: Active = {
      cmd: scaleCmd,
      ctx: { doc: docWithParams, bodies: [], selection: { faces: [], edges: [], bodies: [] } },
      values: { factor, px: 0, py: 0, pz: 0 },
      preview: factor > 0 ? 'ok' : 'error',
    };
    const store = createValueStore<Active | null>(active);
    return renderToStaticMarkup(createElement(Hud, {
      store,
      onChange: () => {},
      onApply: () => {},
      onCancel: () => {},
      onHoleOptions: () => true,
    }));
  };

  const validHtml = makeHudHtml(1);
  assert.doesNotMatch(validHtml, /Unitless factor · greater than 0 and at most 1000/);
  assert.match(validHtml, /aria-label="Factor parameter"/);
  assert.match(validHtml, /wall \(2\.5\)/);
  assert.match(validHtml, /height \(24\)/);

  const invalidHtml = makeHudHtml(0);
  assert.match(invalidHtml, /Unitless factor · greater than 0 and at most 1000/);
  assert.match(invalidHtml, /aria-invalid="true"/);
});

test('#1074: SketchPanel buffers polygon edge length drafts and NodeEditor/Hud wire inline expression mode', () => {
  const sketchSrc = readFileSync(resolve(studioRoot, 'src/ui/SketchPanel.tsx'), 'utf8');
  assert.match(sketchSrc, /const \[edgeDraft, setEdgeDraft\] = useState/);
  assert.match(sketchSrc, /edgeDraft\?\.owner === s && edgeDraft\.index === i/);

  const nodeSrc = readFileSync(resolve(studioRoot, 'src/ui/NodeEditor.tsx'), 'utf8');
  assert.match(nodeSrc, /evaluateNumericExpression|evaluateExpressionDraft/);
  assert.match(nodeSrc, /data-expression-input="true"/);

  const hudSrc = readFileSync(resolve(studioRoot, 'src/ui/Hud.tsx'), 'utf8');
  assert.match(hudSrc, /evaluateNumericExpression|evaluateExpressionDraft|hudExpressionDraft/);
  assert.match(hudSrc, /data-expression-input="true"/);
});

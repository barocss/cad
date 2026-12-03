import test from 'node:test';
import assert from 'node:assert/strict';
import { commandById } from '@barocss/cad-model/app';
import { CAD_ICONS } from '../src/ui/cadIcons';
import { commandIconName } from '../src/ui/commandIcons';
import { iconFor } from '../src/ui/featureIcon';
import { commandNumberRule, featureNumberInvalid, historyNumberRule } from '../src/app/featureNumberInput';

test('cad-studio registers cell-grid command icon, feature icon, and numeric rules cleanly', () => {
  const cmd = commandById('cell-grid');
  assert.ok(cmd, 'cell-grid command must be registered');
  assert.equal(cmd.group, 'modify');

  const iconName = commandIconName('cell-grid', 'category');
  assert.equal(iconName, 'cad-cell-grid');
  assert.ok(CAD_ICONS[iconName], 'cad-cell-grid SVG icon must exist');

  assert.equal(
    iconFor({
      kind: 'cell-grid',
      parent: { node: 1, side: 'solid' },
      face: 'n1.top',
      mode: 'raised',
      cellShape: 'diamond',
      cellSize: 3.5,
      wallWidth: 1.5,
      depth: 1.2,
    }),
    'cad-cell-grid',
  );

  assert.equal(commandNumberRule('cell-grid', 'cellSize'), 'positive');
  assert.equal(commandNumberRule('cell-grid', 'wallWidth'), 'positive');
  assert.equal(commandNumberRule('cell-grid', 'depth'), 'positive');
  assert.equal(commandNumberRule('cell-grid', 'margin'), 'nonnegative-mm');

  assert.equal(featureNumberInvalid(-1, 'positive'), true);
  assert.equal(featureNumberInvalid(0, 'positive'), true);
  assert.equal(featureNumberInvalid(3.5, 'positive'), false);
  assert.equal(featureNumberInvalid(-0.5, 'nonnegative-mm'), true);
  assert.equal(featureNumberInvalid(0, 'nonnegative-mm'), false);

  const histRule = historyNumberRule(
    [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
      { kind: 'extrude', sketch: 0, height: 10 },
      { kind: 'cell-grid', parent: { node: 1, side: 'solid' }, face: 'n1.top', mode: 'cut', cellShape: 'hex', cellSize: 4, wallWidth: 2, depth: 1.5, margin: 2 },
    ],
    2,
    'cellSize',
  );
  assert.equal(histRule, 'positive');
});

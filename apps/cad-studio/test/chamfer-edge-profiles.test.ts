import test from 'node:test';
import assert from 'node:assert/strict';
import {
  commandNumberRule,
  historyNumberRule,
  featureNumberInvalid,
  featureNumberBounds,
  featureNumberRange,
} from '../src/app/featureNumberInput';
import { applyDiagnosticSafeRepairToNode } from '../src/app/featureDiagnostic';
import type { ModelNode } from '@barocss/cad-model/engine/doc';

test('Chamfer creation and History inputs validate distance, distance2, and bevel angle strictly', () => {
  assert.equal(commandNumberRule('chamfer', 'distance'), 'positive');
  assert.equal(commandNumberRule('chamfer', 'distance2'), 'positive');
  assert.equal(commandNumberRule('chamfer', 'angle'), 'chamfer-angle');

  const chamferNode: ModelNode = {
    id: 'n2', kind: 'chamfer', parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.top'], distance: 2, distance2: 5,
  };
  assert.equal(historyNumberRule([chamferNode], 0, 'd'), 'positive');
  assert.equal(historyNumberRule([chamferNode], 0, 'd2'), 'positive');
  assert.equal(historyNumberRule([chamferNode], 0, 'angle'), 'chamfer-angle');

  // Distance 2 rejects <= 0 and non-finite values
  for (const bad of [0, -0.5, '', NaN, Infinity]) assert.equal(featureNumberInvalid(bad, 'positive'), true);
  for (const good of [0.05, 1, 5]) assert.equal(featureNumberInvalid(good, 'positive'), false);

  // Chamfer angle strictly inside (0°, 90°)
  for (const bad of [0, -10, 90, 90.1, 180, '', NaN, Infinity]) assert.equal(featureNumberInvalid(bad, 'chamfer-angle'), true);
  for (const good of [0.5, 15, 30, 45, 60, 89.5]) assert.equal(featureNumberInvalid(good, 'chamfer-angle'), false);
  assert.deepEqual(featureNumberBounds('chamfer-angle'), { min: 0, max: 90 });
  assert.equal(featureNumberRange('chamfer-angle'), 'Greater than 0° and less than 90°');
});

test('Diagnostic safe-limit repair updates either distance or distance2 on chamfer nodes', () => {
  const node: ModelNode = {
    id: 'n2', kind: 'chamfer', parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.top'], distance: 2, distance2: 35,
  };
  const repaired1 = applyDiagnosticSafeRepairToNode(node, { fieldKey: 'd', value: 1.5, limit: 20, unit: 'mm', source: 'kernel-diagnostic', label: 'Set d to 1.5 mm' });
  assert.ok(repaired1 && repaired1.kind === 'chamfer' && repaired1.distance === 1.5 && repaired1.distance2 === 35);

  const repaired2 = applyDiagnosticSafeRepairToNode(node, { fieldKey: 'd2', value: 29, limit: 30, unit: 'mm', source: 'kernel-diagnostic', label: 'Set d2 to 29 mm' });
  assert.ok(repaired2 && repaired2.kind === 'chamfer' && repaired2.distance === 2 && repaired2.distance2 === 29);
});

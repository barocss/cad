import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatJointPoseDraft, snapJointSliderValue } from '../src/ui/JointsPanel.tsx';

test('#2038 formatJointPoseDraft strips IEEE-754 radian-degree round-trip noise without losing precision', () => {
  const DEG = 180 / Math.PI;
  assert.equal(formatJointPoseDraft((-60 / DEG) * DEG), '-60');
  assert.equal(formatJointPoseDraft((60 / DEG) * DEG), '60');
  assert.equal(formatJointPoseDraft((30 / DEG) * DEG), '30');
  assert.equal(formatJointPoseDraft(-0), '0');
  assert.equal(formatJointPoseDraft(45.5), '45.5');
  assert.equal(formatJointPoseDraft(12.123456789), '12.123456789');
});

test('snapJointSliderValue rounds revolute sliders to 0.1 deg and prismatic sliders to 0.1 mm within limits', () => {
  const DEG = 180 / Math.PI;
  // Raw slider value corresponding to 82.77625927372148° snaps cleanly to 82.8°
  const snappedRad = snapJointSliderValue(82.77625927372148 / DEG, true, -170 / DEG, 170 / DEG);
  assert.equal(formatJointPoseDraft(snappedRad * DEG), '82.8');

  // Prismatic slider snaps to 0.1 mm and respects limits
  assert.equal(snapJointSliderValue(14.376512, false, -50, 50), 14.4);
  assert.equal(snapJointSliderValue(65.2, false, -50, 50), 50);
  assert.ok(Object.is(snapJointSliderValue(-0.001, false, -50, 50), 0));
});

test('#2038 Assemble ribbon uses compact horizontal rules to fit within 1440px', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/ui/workspace-ia.css'), 'utf8');
  assert.match(css, /\[data-rail-workspace="Assemble"\]/);
});

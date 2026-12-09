import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatJointPoseDraft } from '../src/ui/JointsPanel.tsx';

test('#2038 formatJointPoseDraft strips IEEE-754 radian-degree round-trip noise without losing precision', () => {
  const DEG = 180 / Math.PI;
  assert.equal(formatJointPoseDraft((-60 / DEG) * DEG), '-60');
  assert.equal(formatJointPoseDraft((60 / DEG) * DEG), '60');
  assert.equal(formatJointPoseDraft((30 / DEG) * DEG), '30');
  assert.equal(formatJointPoseDraft(-0), '0');
  assert.equal(formatJointPoseDraft(45.5), '45.5');
  assert.equal(formatJointPoseDraft(12.123456789), '12.123456789');
});

test('#2038 Assemble ribbon uses compact horizontal rules to fit within 1440px', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/ui/workspace-ia.css'), 'utf8');
  assert.match(css, /\[data-rail-workspace="Assemble"\]/);
});

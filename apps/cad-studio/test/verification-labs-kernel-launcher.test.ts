import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const PANELS = [
  'NurbsSurfaceJoinPanel.tsx',
  'DirectManipulationPanel.tsx',
  'BooleanContactPanel.tsx',
  'CertifiedPredicatesPanel.tsx',
  'ExactThickenPanel.tsx',
  'KernelThroughputPanel.tsx',
  'NonManifoldBooleanPanel.tsx',
];

test('fixture-gated Kernel verification lab panels render a Load Demo launcher instead of returning null', () => {
  for (const file of PANELS) {
    const src = readFileSync(resolve(process.cwd(), 'src/ui', file), 'utf8');
    assert.ok(!/if \(!\w+ \|\| !\w+\) return null;/.test(src), `${file} should not return null when demo fixture is not yet loaded`);
    assert.match(src, /Load .* demo/, `${file} should provide a one-click Load demo button`);
  }
});

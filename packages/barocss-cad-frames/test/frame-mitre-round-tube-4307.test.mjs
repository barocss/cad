import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep } from '@barocss/cad';
import { registerCadFramesOperations } from '../src/index.ts';

registerCadFramesOperations();

const doc = (features) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features,
});

test('#4307: 3D non-horizontal round-tube and circular-sketch mitre corners succeed without false MITRE_SECTIONS_DIFFER', () => {
  const tubeSection = { kind: 'round-tube', diameter: 42.4, wall: 3.2 };

  // 3D tilted / vertical-to-horizontal triangle of round-tube members
  const resTube = evaluateCadPart(doc([
    {
      id: 'ftube',
      kind: 'frame',
      points: [[0, 0, 0], [300, 0, 0], [300, 200, 250]],
      segments: [[0, 1], [1, 2], [2, 0]],
      section: tubeSection,
      corners: { default: 'mitre' },
    },
  ]));
  assert.equal(resTube.outputs.length, 3);
  for (const out of resTube.outputs) {
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `${out.id} strict check failed: ${chk.issues.map(i => i.message).join('; ')}`);
  }

  // Vertical-to-horizontal 3D round-tube L-corner (where vertical fallback up-vector rotates seam 90 deg)
  const resVert = evaluateCadPart(doc([
    {
      id: 'fvert',
      kind: 'frame',
      points: [[0, 0, 0], [0, 0, 200], [180, 120, 200]],
      segments: [[0, 1], [1, 2]],
      section: tubeSection,
      corners: { default: 'mitre' },
    },
  ]));
  assert.equal(resVert.outputs.length, 2);
  for (const out of resVert.outputs) {
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `${out.id} strict check failed: ${chk.issues.map(i => i.message).join('; ')}`);
  }

  // Genuinely mismatched circular diameters MUST still be refused with MITRE_SECTIONS_DIFFER
  assert.throws(
    () => evaluateCadPart(doc([
      {
        id: 'fmismatch',
        kind: 'frame',
        points: [[0, 0, 0], [200, 0, 0], [200, 0, 200]],
        segments: [[0, 1], [1, 2]],
        section: { kind: 'round-tube', diameter: 42.4, wall: 3.2 },
        overrides: [{ member: 1, section: { kind: 'round-tube', diameter: 48.3, wall: 3.2 } }],
        corners: { default: 'mitre' },
      },
    ])),
    err => /MITRE_SECTIONS_DIFFER|different sections|do not match/.test(err?.message ?? ''),
  );
});

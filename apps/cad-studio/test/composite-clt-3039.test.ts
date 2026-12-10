import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COMPOSITE_LAMINA_OPTIONS,
  COMPOSITE_LAYUP_OPTIONS,
  formatReserveFactor,
  runCompositeCltCalculation,
} from '../src/ui/compositeCltPanelModel';

test('Composite CLT solves ABD matrix & Tsai-Wu FPF across all 4 prepreg systems and 5 layups (#3039)', () => {
  for (const mat of COMPOSITE_LAMINA_OPTIONS) {
    for (const layup of COMPOSITE_LAYUP_OPTIONS) {
      const res = runCompositeCltCalculation({
        materialId: mat.id,
        layupId: layup.id,
        plyThicknessMM: 0.15,
        nxNPerMM: 120,
        nyNPerMM: 0,
        nxyNPerMM: 20,
        mxNMMPerMM: 10,
      });
      assert.equal(res.plyCount, layup.anglesDeg.length);
      assert.ok(res.effectiveExMPa > 0 && res.effectiveEyMPa > 0 && res.effectiveGxyMPa > 0);
      assert.ok(res.minTsaiWuReserveFactor > 0);
      assert.ok(res.minTsaiHillReserveFactor > 0);
      if (layup.id === 'asymmetric') {
        assert.equal(res.isSymmetric, false);
      } else {
        assert.equal(res.isSymmetric, true);
      }
    }
  }
});

test('Quasi-isotropic [0/+-45/90]s has matching Ex and Ey moduli (#3039)', () => {
  const qi = runCompositeCltCalculation({
    materialId: 't300-5208',
    layupId: 'quasi-iso',
    plyThicknessMM: 0.15,
    nxNPerMM: 180,
    nyNPerMM: 0,
    nxyNPerMM: 35,
    mxNMMPerMM: 0,
  });
  assert.ok(Math.abs(qi.effectiveExMPa - qi.effectiveEyMPa) / qi.effectiveExMPa < 1e-4);
  assert.equal(qi.isSymmetric, true);
  assert.equal(qi.isBalanced, true);
  assert.equal(formatReserveFactor(120), '>99×');
  assert.equal(formatReserveFactor(2.345), '2.35×');
});

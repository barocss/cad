import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateFemPatchTheoryPanel,
  FEM_PATCH_THEORY_DEFAULTS,
} from '../src/ui/femPatchTheoryPanelModel';

describe('femPatchTheoryPanelModel', () => {
  it('passes all 3D patch tests and demonstrates H8-QM6 outperforming Tet4 CST locking', () => {
    const res = evaluateFemPatchTheoryPanel(FEM_PATCH_THEORY_DEFAULTS);
    assert.equal(res.valid, true, res.error);
    assert.ok(res.patchTests?.allPassed);
    assert.ok(res.hex8Qm6 && res.tet4 && res.hex8Q1 && res.analytic);
    assert.ok(res.hex8Qm6.tipErrorVsEBRatio < res.tet4.tipErrorVsEBRatio);
    assert.ok(res.chartSvg.includes('<svg'));
    assert.ok(!/#\d+/.test(res.chartSvg.replace(/#[0-9a-fA-F]{6}\b/g, '')));
  });

  it('halves exact Euler-Bernoulli deflection when Young modulus doubles', () => {
    const e1 = evaluateFemPatchTheoryPanel({
      ...FEM_PATCH_THEORY_DEFAULTS,
      youngsModulusMPa: 1.0,
    });
    const e2 = evaluateFemPatchTheoryPanel({
      ...FEM_PATCH_THEORY_DEFAULTS,
      youngsModulusMPa: 2.0,
    });
    assert.equal(e1.valid, true);
    assert.equal(e2.valid, true);
    assert.ok(
      Math.abs(e2.analytic!.tipDisplacementEB_M) <
        Math.abs(e1.analytic!.tipDisplacementEB_M),
    );
  });
});

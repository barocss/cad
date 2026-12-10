import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CFRP_KINEMATIC_DEFAULTS,
  CFRP_LAYUP_PRESETS,
  evaluateCfrpKinematicDxfPanel,
} from '../src/ui/cfrpKinematicDxfPanelModel';

describe('cfrpKinematicDrapingDxfPanelModel', () => {
  it('computes CLT stiffness, kinematic draping heatmap, and CNC ply DXF across layups', () => {
    for (const layup of CFRP_LAYUP_PRESETS) {
      const res = evaluateCfrpKinematicDxfPanel({
        ...CFRP_KINEMATIC_DEFAULTS,
        layupId: layup.id,
      });
      assert.equal(res.valid, true, res.error);
      assert.ok(res.clt);
      assert.ok(res.drape);
      assert.ok(res.dxf);
      assert.ok(res.clt.effectiveExMPa > 10000);
      assert.ok(res.dxf.dxfText.includes('LWPOLYLINE'));
      assert.ok(res.dxf.totalCutPerimeterMM > 100);
      assert.ok(res.heatmapSvg.includes('<svg'));
      assert.ok(!/#\d+/.test(res.heatmapSvg.replace(/#[0-9a-fA-F]{6}\b/g, '')));
    }
  });

  it('reduces max draping shear angle when dart relief is enabled on steep fairing', () => {
    const raw = evaluateCfrpKinematicDxfPanel({
      ...CFRP_KINEMATIC_DEFAULTS,
      domeHeightMM: 145,
      dartReliefEnabled: false,
    });
    const relieved = evaluateCfrpKinematicDxfPanel({
      ...CFRP_KINEMATIC_DEFAULTS,
      domeHeightMM: 145,
      dartReliefEnabled: true,
    });
    assert.equal(raw.valid, true);
    assert.equal(relieved.valid, true);
    assert.ok(
      (relieved.drape?.maxShearAngleDeg ?? 999) <= (raw.drape?.maxShearAngleDeg ?? 0),
    );
  });
});

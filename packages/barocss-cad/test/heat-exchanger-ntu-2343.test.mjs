import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeHeatExchangerLmtd,
  analyzeHeatExchangerNtu,
} from '../dist/index.js';

describe('Wave 15 Item 2 (#2343) — ASME TEMA Heat Exchanger LMTD & Effectiveness-NTU', () => {
  it('verifies exact LMTD-vs-NTU mathematical duality across counter-flow, parallel-flow, and 1-2 shell-and-tube exchangers', () => {
    const surfaceAreaM2 = 12.5;
    const uClean = 650;
    const rf = 0.00025; // fouling resistance (m^2*K)/W

    for (const arrangement of ['counter-flow', 'parallel-flow', 'shell-tube-1-2']) {
      const ntuRes = analyzeHeatExchangerNtu({
        arrangement,
        hotInletTempC: 120,
        coldInletTempC: 25,
        hotCapacityRateWPerK: 4200,
        coldCapacityRateWPerK: 6000,
        overallUValueWPerM2K: uClean,
        surfaceAreaM2,
        foulingFactorM2KPerW: rf,
      });

      // Exact energy conservation: Ch*(Thi - Tho) === Cc*(Tco - Tci) === actualHeatDutyW
      const qHot = 4200 * (120 - ntuRes.hotOutletTempC);
      const qCold = 6000 * (ntuRes.coldOutletTempC - 25);
      assert.ok(Math.abs(qHot - ntuRes.actualHeatDutyW) < 1e-6);
      assert.ok(Math.abs(qCold - ntuRes.actualHeatDutyW) < 1e-6);

      // Exact duality: feeding NTU outlet temps & Q into LMTD MUST recover exact surfaceAreaM2!
      const lmtdRes = analyzeHeatExchangerLmtd({
        arrangement,
        hotInletTempC: 120,
        hotOutletTempC: ntuRes.hotOutletTempC,
        coldInletTempC: 25,
        coldOutletTempC: ntuRes.coldOutletTempC,
        heatDutyW: ntuRes.actualHeatDutyW,
        overallUValueWPerM2K: uClean,
        foulingFactorM2KPerW: rf,
      });
      assert.ok(
        Math.abs(lmtdRes.requiredAreaM2 - surfaceAreaM2) / surfaceAreaM2 < 1e-9,
        `${arrangement}: LMTD area=${lmtdRes.requiredAreaM2} vs ${surfaceAreaM2}`,
      );
      assert.ok(lmtdRes.foulingOverSurfacePercent > 10);
      if (arrangement === 'shell-tube-1-2') {
        assert.ok(lmtdRes.correctionFactorF > 0.75 && lmtdRes.correctionFactorF < 1.0);
        assert.equal(lmtdRes.meetsTemaFactorRule, true);
      } else {
        assert.equal(lmtdRes.correctionFactorF, 1.0);
      }
    }
  });

  it('verifies thermodynamic effectiveness ordering (counter-flow > crossflow > shell-tube > parallel-flow) and phase-change Cr=0 limit', () => {
    const common = {
      hotInletTempC: 150,
      coldInletTempC: 30,
      hotCapacityRateWPerK: 3000,
      coldCapacityRateWPerK: 3000, // balanced Cr = 1.0
      overallUValueWPerM2K: 500,
      surfaceAreaM2: 12, // NTU = 2.0
    };
    const cf = analyzeHeatExchangerNtu({ ...common, arrangement: 'counter-flow' });
    const xf = analyzeHeatExchangerNtu({ ...common, arrangement: 'crossflow-unmixed' });
    const st = analyzeHeatExchangerNtu({ ...common, arrangement: 'shell-tube-1-2' });
    const pf = analyzeHeatExchangerNtu({ ...common, arrangement: 'parallel-flow' });
    const pc = analyzeHeatExchangerNtu({ ...common, arrangement: 'phase-change' });

    // Balanced counter-flow exact limit: eps = NTU / (1 + NTU) = 2/3
    assert.ok(Math.abs(cf.effectiveness - 2 / 3) < 1e-12);
    // Phase-change (condenser/evaporator, Cr=0): eps = 1 - exp(-2)
    assert.ok(Math.abs(pc.effectiveness - (1 - Math.exp(-2))) < 1e-12);
    // Strict thermodynamic hierarchy at equal NTU & Cr = 1:
    assert.ok(pc.effectiveness > cf.effectiveness);
    assert.ok(cf.effectiveness > xf.effectiveness);
    assert.ok(xf.effectiveness > st.effectiveness);
    assert.ok(st.effectiveness > pf.effectiveness);
  });
});

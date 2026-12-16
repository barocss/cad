import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, exportStep, importStep, brepMassProperties, DETERMINISTIC_STEP_TIMESTAMP } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/index.ts';

registerCadSheetOperations();

test('#4320: sheet-lofted-flange STEP round-trip preserves strict B-Rep validity and volume across all 12 forming×side×seamGap modes', () => {
  for (const forming of ['bent', 'formed']) {
    for (const side of ['outside', 'inside', 'midplane']) {
      for (const seamGap of [0, 2]) {
        const snap = evaluateCadPart({
          format: 'barocss-cad-part',
          version: 1,
          units: 'mm',
          parameters: {},
          features: [
            { id: 'skA', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [-50, -50], max: [50, 50] },
            { id: 'skB', kind: 'sketch', plane: { origin: [0, 0, 100], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: 30 },
            { id: 'lf', kind: 'sheet-lofted-flange', sketchA: 'skA', sketchB: 'skB', thickness: 2, bendRadius: 3, kFactor: 0.44, forming, side, seamGap, facetsPerQuarter: 4 },
          ],
        });
        const orig = snap.outputs[0].brep;
        const origChk = checkBrep(orig, { strict: true });
        assert.equal(origChk.valid, true, `${forming}/${side}/gap=${seamGap} orig strict`);

        const step = exportStep([orig], { timestamp: DETERMINISTIC_STEP_TIMESTAMP });
        const reBrep = importStep(step);
        const rtChk = checkBrep(reBrep, { strict: true });
        assert.equal(rtChk.valid, true, `${forming}/${side}/gap=${seamGap} STEP RT: ${rtChk.issues.slice(0, 2).join('; ')}`);

        const vOrig = brepMassProperties(orig, 1).volume;
        const vRt = brepMassProperties(reBrep, 1).volume;
        const relErr = Math.abs(vRt - vOrig) / vOrig;
        assert.ok(relErr < 1e-4, `${forming}/${side}/gap=${seamGap} volume relErr=${relErr}`);
      }
    }
  }
});

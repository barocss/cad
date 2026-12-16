import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrepError,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  regionShell,
  regionShellWithReport,
  shellSolidResilient,
} from '../dist/index.js';

const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };

function makeBox() {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'rectangle', min: [-20, -10], max: [20, 10] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 15 },
    ],
  });
  return snap.outputs.find((o) => o.id === 'ex').brep;
}

test('#4591: shellSolidResilient and regionShell refuse excessive wall thickness instead of silent no-op', () => {
  const box = makeBox();
  const baseVol = brepMassProperties(box, 1).volume;
  assert.ok(Math.abs(baseVol - 12000) < 1e-6);

  for (const t of [10, 11, 20, 100]) {
    assert.throws(
      () => shellSolidResilient(box, { thicknessMM: t, openFaces: ['ex.top'] }),
      (err) => err instanceof BrepError && /WALL_TOO_THIN|no hollow/i.test(err.message),
      `expected shellSolidResilient open t=${t} to refuse`,
    );
    assert.throws(
      () => shellSolidResilient(box, { thicknessMM: t, openFaces: [] }),
      (err) => err instanceof BrepError && /WALL_TOO_THIN|no hollow/i.test(err.message),
      `expected shellSolidResilient closed t=${t} to refuse`,
    );
    assert.throws(
      () => regionShell(box, t, new Set(['ex.top']), `reg_open_${t}`),
      (err) => err instanceof BrepError && /WALL_TOO_THIN|no hollow/i.test(err.message),
      `expected regionShell open t=${t} to refuse`,
    );
    assert.throws(
      () => regionShellWithReport(box, t, new Set(), `reg_closed_${t}`),
      (err) => err instanceof BrepError && /WALL_TOO_THIN|no hollow/i.test(err.message),
      `expected regionShellWithReport closed t=${t} to refuse`,
    );
  }

  // Positive control: valid wall thickness still shells cleanly and reduces volume.
  const openOk = shellSolidResilient(box, { thicknessMM: 2, openFaces: ['ex.top'] });
  assert.equal(checkBrep(openOk.brep, { strict: true }).valid, true);
  assert.ok(openOk.shelledVolumeMM3 < baseVol - 5000);

  const regOk = regionShell(box, 2, new Set(['ex.top']), 'reg_ok');
  assert.equal(checkBrep(regOk, { strict: true }).valid, true);
  assert.ok(brepMassProperties(regOk, 1).volume < baseVol - 5000);
});

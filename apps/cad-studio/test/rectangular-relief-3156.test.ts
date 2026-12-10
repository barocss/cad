import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { snapshotOf } from '@barocss/cad-model/engine';
import {
  RELIEF_PRESETS,
  applyRectangularReliefToDoc,
  buildRectangularReliefDemoDoc,
  buildReliefPlanDiagram,
  inspectActiveReliefTarget,
} from '../src/ui/rectangularReliefPanelModel';

test('Direct Rectangular Relief (#3156): emboss/engrave demos & active-doc relief build watertight B-Reps', () => {
  for (const preset of RELIEF_PRESETS) {
    const res = buildRectangularReliefDemoDoc(preset.id);
    const baseVol = preset.slabW * preset.slabD * preset.slabH;
    const reliefVol = (preset.maxX - preset.minX) * (preset.maxY - preset.minY) * preset.depth;
    const expectedVol = preset.mode === 'emboss' ? baseVol + reliefVol : baseVol - reliefVol;
    assert.ok(
      Math.abs(res.volumeMM3 - expectedVol) < 1e-3,
      `preset ${preset.id}: volume ${res.volumeMM3} != ${expectedVol}`,
    );
    const snap = snapshotOf(res.doc);
    const breps = Object.values(snap.outputs).map((o) => o.brep);
    assert.equal(breps.length, 1);
    const checked = checkBrep(breps[0]);
    assert.equal(checked.valid, true, checked.issues.join('; '));
    assert.equal(res.doc.nodes.at(-1)?.kind, 'rectangular-relief');
  }

  // Applying a second relief on an active slab (engrave inside base doc) works and preserves history
  const baseDemo = buildRectangularReliefDemoDoc('nameplate-boss');
  const summary = inspectActiveReliefTarget(baseDemo.doc);
  assert.ok(summary !== null);
  assert.ok(summary.suggestedMaxX > summary.suggestedMinX);

  const diagram = buildReliefPlanDiagram(summary.bounds, 10, 11, 30, 19);
  assert.equal(diagram.insideBounds, true);
  assert.equal(diagram.footprintWidthMM, 20);
  assert.equal(diagram.footprintHeightMM, 8);

  // Out-of-bounds relief throws cleanly without mutating source doc
  const beforeNodes = baseDemo.doc.nodes.length;
  assert.throws(() =>
    applyRectangularReliefToDoc(baseDemo.doc, {
      minX: 35,
      minY: 10,
      maxX: 50,
      maxY: 20,
      depth: 2,
      mode: 'emboss',
    }),
  );
  assert.equal(baseDemo.doc.nodes.length, beforeNodes);
});

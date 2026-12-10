import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, type CadPartFeature } from '@barocss/cad';
import { projectBreps, projectFourViews, renderSvg } from '../src/index.js';

function evalStrict(features: readonly CadPartFeature[]) {
  const res = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  assert.equal(res.outputs.length, 1);
  const brep = res.outputs[0].brep;
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, check.issues.join('; '));
  return [brep];
}

test('enclosure features (mounting-boss, lip-groove, snap-fit, vent): four-view projection and SVG output', () => {
  const breps = evalStrict([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 70] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 24 },
    { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 3 },
    { id: 'lip', kind: 'lip-groove', target: 'sh', face: 'box.top', lipHeight: 2.5, lipThickness: 1.5, clearance: 0.15, side: 'inner', mode: 'lip' },
    { id: 'vent1', kind: 'vent', target: 'lip', face: 'sh.floor', boundary: 'rectangle', center: [50, 35], width: 34, height: 22, pattern: 'linear', rimWidth: 2, sparWidth: 2, slotWidth: 3 },
    { id: 'boss1', kind: 'mounting-boss', target: 'vent1', face: 'sh.floor', center: [16, 16], outerDiameter: 10, height: 14, holeDiameter: 3.5, holeDepth: 11, ribCount: 4, ribThickness: 1.6, ribHeight: 9, ribLength: 4 },
    { id: 'snap1', kind: 'snap-fit', target: 'boss1', face: 'box.top', position: [50, 1.5], direction: 270, baseThickness: 2.2, tipThickness: 1.3, beamLength: 9, width: 8, hookUndercut: 1.4, entryAngle: 30, retentionAngle: 85 },
  ]);

  const doc = projectFourViews(breps);
  assert.deepEqual(doc.views.map(v => v.id), ['front', 'top', 'right', 'iso']);
  assert.deepEqual(doc.diagnostics, []);

  for (const view of doc.views) {
    const visiblePieces = view.projection.edges.flatMap(e => e.pieces).filter(p => p.visible && p.ink !== false);
    assert.ok(visiblePieces.length >= 8, `${view.id}: expected >=8 visible projected pieces, got ${visiblePieces.length}`);
  }
  const topVisible = doc.views[1].projection.edges.flatMap(e => e.pieces).filter(p => p.visible && p.ink !== false);
  assert.ok(topVisible.length >= 40, `top view should show boss, ribs, lip, snap-fit, and vent slots (got ${topVisible.length})`);
  const frontHidden = doc.views[0].projection.edges.flatMap(e => e.pieces).filter(p => !p.visible && p.ink !== false);
  assert.ok(frontHidden.length > 0, 'front view should include hidden lines for interior boss and floor vent');

  const topOnly = projectBreps(breps, { view: 'top' });
  assert.equal(topOnly.views.length, 1);
  assert.deepEqual(topOnly.diagnostics, []);

  const svg = renderSvg(doc, { hiddenLines: true });
  assert.ok(svg.includes('<svg') && svg.includes('</svg>'));
  assert.match(svg, /stroke-dasharray="4 4"/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileSurfaceTextureSymbol,
  compileWeldCalloutSymbol,
  renderManufacturingAnnotationsSvg,
} from '../src/surface-weld-symbols';

test('compileSurfaceTextureSymbol handles ISO 1302 removal-required, prohibited, and PMI metadata', () => {
  const machined = compileSurfaceTextureSymbol({
    id: 'sf-1',
    standard: 'ISO-1302',
    process: 'removal-required',
    parameter: 'Ra',
    valueUm: 1.6,
    lay: '⊥',
    machiningMethod: 'GROUND',
    machiningAllowanceMm: 0.5,
    allAround: true,
    target: [50, 40],
  });

  assert.equal(machined.kind, 'surface-texture');
  assert.equal(machined.pmi.standard, 'ISO-1302');
  assert.equal(machined.pmi.process, 'removal-required');
  assert.equal(machined.pmi.valueUm, 1.6);
  assert.equal(machined.pmi.lay, '⊥');
  assert.equal(machined.pmi.allAround, true);
  assert.ok(machined.lines.length >= 4);
  assert.ok(machined.circles.length >= 1);
  assert.ok(machined.texts.some((t) => t.text === 'Ra 1.6'));
  assert.ok(machined.texts.some((t) => t.text === 'GROUND'));

  const prohibited = compileSurfaceTextureSymbol({
    process: 'removal-prohibited',
    parameter: 'Rz',
    valueUm: 6.3,
    target: [10, 10],
  });
  assert.equal(prohibited.circles.length, 1);
  assert.ok(prohibited.texts.some((t) => t.text === 'Rz 6.3'));
});

test('compileWeldCalloutSymbol generates ISO 2553 fillet and AWS A2.4 bevel callouts with flags and tail note', () => {
  const fillet = compileWeldCalloutSymbol({
    id: 'w-1',
    standard: 'ISO-2553',
    weldType: 'fillet',
    side: 'both',
    throatSizeMm: 4,
    lengthMm: 50,
    pitchMm: 100,
    count: 4,
    allAround: true,
    fieldWeld: true,
    tailNote: 'GMAW',
    target: [100, 60],
    referenceOrigin: [120, 75],
  });

  assert.equal(fillet.kind, 'weld-callout');
  assert.equal(fillet.pmi.standard, 'ISO-2553');
  assert.equal(fillet.pmi.weldType, 'fillet');
  assert.equal(fillet.pmi.side, 'both');
  assert.equal(fillet.pmi.throatSizeMm, 4);
  assert.equal(fillet.pmi.allAround, true);
  assert.equal(fillet.pmi.fieldWeld, true);
  assert.ok(fillet.lines.some((l) => l.dash === 'dashed'), 'ISO 2553 should include dashed reference line');
  assert.ok(fillet.texts.some((t) => t.text === 'a4'));
  assert.ok(fillet.texts.some((t) => t.text === '4×50(100)'));
  assert.ok(fillet.texts.some((t) => t.text === 'GMAW'));

  assert.throws(
    () => compileWeldCalloutSymbol({ weldType: 'fillet', side: 'arrow', target: [0, 0], referenceOrigin: [10, 10] }),
    /legSizeMm or throatSizeMm/,
  );
});

test('renderManufacturingAnnotationsSvg renders valid escaped SVG group for surface and weld symbols', () => {
  const sf = compileSurfaceTextureSymbol({
    id: 'sf-<1>',
    process: 'any',
    parameter: 'Ra',
    valueUm: 3.2,
    target: [20, 20],
  });
  const weld = compileWeldCalloutSymbol({
    id: 'w-2',
    standard: 'AWS-A2.4',
    weldType: 'v-groove',
    side: 'arrow',
    legSizeMm: 6,
    tailNote: 'TIG',
    target: [60, 20],
    referenceOrigin: [80, 35],
  });

  const svg = renderManufacturingAnnotationsSvg([sf, weld]);
  assert.ok(svg.includes('data-layer="DIM"'));
  assert.ok(svg.includes('data-symbol="surface-texture"'));
  assert.ok(svg.includes('data-symbol="weld-callout"'));
  assert.ok(svg.includes('data-id="sf-&lt;1&gt;"'));
  assert.ok(svg.includes('Ra 3.2'));
  assert.ok(svg.includes('z6'));
  assert.ok(svg.includes('TIG'));
});

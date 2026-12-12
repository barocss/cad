import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LASER_CUT_DXF_VERSION,
  exportLaserCutDxf,
  validateLaserCutDxf,
} from '../dist/mfg.js';

function makeRoundedBracketSegments(
  x0: number,
  y0: number,
  w: number,
  h: number,
  r: number,
) {
  return [
    { kind: 'line' as const, a: [x0 + r, y0] as const, b: [x0 + w - r, y0] as const },
    { kind: 'arc' as const, center: [x0 + w - r, y0 + r] as const, radius: r, startAngle: -Math.PI / 2, endAngle: 0, ccw: true },
    { kind: 'line' as const, a: [x0 + w, y0 + r] as const, b: [x0 + w, y0 + h - r] as const },
    { kind: 'arc' as const, center: [x0 + w - r, y0 + h - r] as const, radius: r, startAngle: 0, endAngle: Math.PI / 2, ccw: true },
    { kind: 'line' as const, a: [x0 + w - r, y0 + h] as const, b: [x0 + r, y0 + h] as const },
    { kind: 'arc' as const, center: [x0 + r, y0 + h - r] as const, radius: r, startAngle: Math.PI / 2, endAngle: Math.PI, ccw: true },
    { kind: 'line' as const, a: [x0, y0 + h - r] as const, b: [x0, y0 + r] as const },
    { kind: 'arc' as const, center: [x0 + r, y0 + r] as const, radius: r, startAngle: Math.PI, endAngle: 1.5 * Math.PI, ccw: true },
  ];
}

test('#3481 (1): exports 1:1 mm ($INSUNITS = 4) closed LWPOLYLINE/arc outer+inner contours and isolated BEND layer with zero text/dimensions/borders', () => {
  const res = exportLaserCutDxf({
    contours: [
      { kind: 'segments', segments: makeRoundedBracketSegments(25, 15, 120, 60, 6) },
      { kind: 'circle', center: [45, 45], radius: 4.5 },
      { kind: 'circle', center: [125, 45], radius: 4.5 },
      { kind: 'polyline', points: [[70, 35], [100, 35], [100, 55], [70, 55]] },
    ],
    bendLines: [
      { a: [55, 15], b: [55, 75], direction: 'up', angleDeg: 90, radiusMm: 1.5 },
      { a: [115, 15], b: [115, 75], direction: 'down', angleDeg: 90, radiusMm: 1.5 },
    ],
  });

  assert.equal(res.contract, LASER_CUT_DXF_VERSION);
  assert.equal(res.units, 'mm');
  assert.equal(res.insunits, 4);
  assert.equal(res.scale, 1);
  assert.equal(res.outerContourCount, 1);
  assert.equal(res.innerContourCount, 3);
  assert.equal(res.bendLineCount, 2);

  // Translated to min-corner origin [0, 0] with exact 1:1 mm dimensions.
  assert.ok(Math.abs(res.boundingBoxMm.min[0]) < 1e-6);
  assert.ok(Math.abs(res.boundingBoxMm.min[1]) < 1e-6);
  assert.ok(Math.abs(res.boundingBoxMm.width - 120) < 1e-6);
  assert.ok(Math.abs(res.boundingBoxMm.height - 60) < 1e-6);

  // Portal compliance checks must all pass.
  assert.equal(res.portalChecks.passed, true, `Issues: ${res.portalChecks.issues.join('; ')}`);
  assert.equal(res.portalChecks.insunitsMm, true);
  assert.equal(res.portalChecks.hasText, false);
  assert.equal(res.portalChecks.hasDimensions, false);
  assert.equal(res.portalChecks.hasTitleBlock, false);
  assert.equal(res.portalChecks.hasOpenCutContours, false);
  assert.equal(res.portalChecks.bendLinesIsolated, true);

  // Verify DXF entities: 2 closed LWPOLYLINE (outer + rect cutout), 2 CIRCLE (bolt holes), 2 LINE (BEND layer).
  assert.equal(res.dxf.report.modelSpace.LWPOLYLINE, 2);
  assert.equal(res.dxf.report.modelSpace.CIRCLE, 2);
  assert.equal(res.dxf.report.modelSpace.LINE, 2);
  assert.equal(res.dxf.report.modelSpace.TEXT, undefined);
  assert.equal(res.dxf.report.modelSpace.MTEXT, undefined);
  assert.equal(res.dxf.report.modelSpace.DIMENSION, undefined);
  assert.equal(res.dxf.report.modelSpace.HATCH, undefined);
  assert.equal(res.dxf.report.modelSpace.INSERT, undefined);
  assert.match(res.dxf.text, /\$INSUNITS\r?\n\s*70\r?\n\s*4\r?\n/);
  assert.ok(res.dxf.text.includes('BEND'));
});

test('#3481 (2): portal presets (sendcutsend, oshcut, laserboost) emit expected layer conventions and pass validation', () => {
  const plate = [
    { kind: 'polyline' as const, points: [[0, 0] as const, [80, 0] as const, [80, 40] as const, [0, 40] as const] },
    { kind: 'circle' as const, center: [40, 20] as const, radius: 8 },
  ];

  const scs = exportLaserCutDxf({ contours: plate, options: { preset: 'sendcutsend', originMode: 'preserve' } });
  assert.equal(scs.layers.outer, 'CUT');
  assert.equal(scs.layers.inner, 'CUT');
  assert.equal(scs.layers.bend, undefined);
  assert.equal(scs.portalChecks.passed, true);

  const osh = exportLaserCutDxf({
    contours: plate,
    bendLines: [{ a: [20, 0], b: [20, 40] }],
    options: { preset: 'oshcut' },
  });
  assert.equal(osh.layers.outer, 'CUT_OUTER');
  assert.equal(osh.layers.inner, 'CUT_INNER');
  assert.equal(osh.layers.bend, 'BEND');
  assert.equal(osh.portalChecks.passed, true);

  const lb = exportLaserCutDxf({ contours: plate, options: { preset: 'laserboost' } });
  assert.equal(lb.layers.outer, 'OUTER_CONTOUR');
  assert.equal(lb.layers.inner, 'INNER_CONTOUR');
  assert.equal(lb.portalChecks.passed, true);
});

test('#3481 (3): refuses open cutting contours and flags non-compliant drawing DXFs with text/dimensions/title blocks', () => {
  assert.throws(
    () =>
      exportLaserCutDxf({
        contours: [
          {
            kind: 'segments',
            segments: [
              { kind: 'line', a: [0, 0], b: [50, 0] },
              { kind: 'line', a: [50, 0], b: [50, 30] },
              { kind: 'line', a: [50, 30], b: [2, 30] }, // Open gap > tolerance
            ],
          },
        ],
      }),
    /Open laser-cut contour/,
  );

  // Simulated drawing DXF containing TEXT, DIMENSION, and TITLE_BLOCK layer must fail portal validation.
  const dirtyDrawingDxf = [
    '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'TABLES', '2', 'TITLE_BLOCK', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'TEXT', '8', 'TEXT', '1', 'PART A',
    '0', 'DIMENSION', '8', 'DIMENSIONS',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');
  const check = validateLaserCutDxf(dirtyDrawingDxf);
  assert.equal(check.passed, false);
  assert.equal(check.hasText, true);
  assert.equal(check.hasDimensions, true);
  assert.equal(check.hasTitleBlock, true);
});

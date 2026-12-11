import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  writeDxf,
  parseDxf,
  dxfToSketchCurves,
  decodeDxfText,
  isDxfImportError,
  DXF_IMPORTER_VERSION,
  evaluateCadPart,
  outputOf,
  checkBrep,
  brepMassProperties,
  evaluateNurbs2D2,
} from '../dist/index.js';
import { caseRuns } from './dxf-cases.mjs';

const CONFORMANCE_ROOT = resolve(import.meta.dirname, '../conformance/r11b');

const TOL = 1e-9;
const near = (a, b, what, tol = TOL) =>
  assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${what}: ${a} vs ${b}`);
const nearXY = (a, b, what, tol = TOL) => {
  near(a[0], b[0], `${what}.x`, tol);
  near(a[1], b[1], `${what}.y`, tol);
};
const deg360 = x => ((x % 360) + 360) % 360;

function compareEntities(expected, actual, where) {
  assert.equal(actual.type, expected.type, `${where} type`);
  assert.equal(actual.layer ?? '0', expected.layer ?? '0', `${where} layer`);
  switch (expected.type) {
    case 'line':
      nearXY(actual.a, expected.a, `${where}.a`);
      nearXY(actual.b, expected.b, `${where}.b`);
      return;
    case 'circle':
      nearXY(actual.center, expected.center, `${where}.center`);
      near(actual.radius, expected.radius, `${where}.radius`);
      return;
    case 'arc':
      nearXY(actual.center, expected.center, `${where}.center`);
      near(actual.radius, expected.radius, `${where}.radius`);
      near(deg360(actual.start), deg360(expected.start), `${where}.start`);
      near(deg360(actual.end), deg360(expected.end), `${where}.end`);
      return;
    case 'ellipse':
      nearXY(actual.center, expected.center, `${where}.center`);
      nearXY(actual.major, expected.major, `${where}.major`);
      near(actual.ratio, expected.ratio, `${where}.ratio`);
      near(Math.cos(actual.start), Math.cos(expected.start), `${where}.cos(start)`);
      near(Math.sin(actual.start), Math.sin(expected.start), `${where}.sin(start)`);
      return;
    case 'lwpolyline':
      assert.equal(!!actual.closed, !!expected.closed, `${where}.closed`);
      assert.equal(actual.points.length, expected.points.length, `${where}.points.length`);
      for (let i = 0; i < expected.points.length; i++) {
        nearXY(actual.points[i], expected.points[i], `${where}.points[${i}]`);
        near(actual.bulges?.[i] ?? 0, expected.bulges?.[i] ?? 0, `${where}.bulges[${i}]`);
      }
      return;
    case 'spline':
      assert.equal(actual.degree, expected.degree, `${where}.degree`);
      assert.equal(actual.knots.length, expected.knots.length, `${where}.knots.length`);
      for (let i = 0; i < expected.knots.length; i++) near(actual.knots[i], expected.knots[i], `${where}.knots[${i}]`);
      assert.equal(actual.control.length, expected.control.length, `${where}.control.length`);
      for (let i = 0; i < expected.control.length; i++) nearXY(actual.control[i], expected.control[i], `${where}.control[${i}]`);
      if (expected.weights) {
        assert.equal(actual.weights?.length, expected.weights.length, `${where}.weights.length`);
        for (let i = 0; i < expected.weights.length; i++) near(actual.weights[i], expected.weights[i], `${where}.weights[${i}]`);
      }
      return;
    case 'text':
      assert.equal(actual.text, expected.text, `${where}.text`);
      near(actual.height, expected.height, `${where}.height`);
      nearXY(actual.at, expected.at, `${where}.at`);
      near(deg360(actual.rotation ?? 0), deg360(expected.rotation ?? 0), `${where}.rotation`);
      assert.equal(actual.align ?? 'left', expected.align ?? 'left', `${where}.align`);
      return;
    case 'mtext':
      assert.equal(actual.text, expected.text, `${where}.text`);
      near(actual.height, expected.height, `${where}.height`);
      nearXY(actual.at, expected.at, `${where}.at`);
      near(deg360(actual.rotation ?? 0), deg360(expected.rotation ?? 0), `${where}.rotation`);
      return;
    case 'solid':
      assert.equal(actual.points.length, expected.points.length, `${where}.points.length`);
      for (let i = 0; i < expected.points.length; i++) nearXY(actual.points[i], expected.points[i], `${where}.points[${i}]`);
      return;
    case 'hatch':
      assert.equal(actual.fill.kind, expected.fill.kind, `${where}.fill.kind`);
      assert.equal(actual.loops.length, expected.loops.length, `${where}.loops.length`);
      for (let k = 0; k < expected.loops.length; k++) {
        assert.equal(actual.loops[k].points.length, expected.loops[k].points.length, `${where}.loops[${k}]`);
        for (let i = 0; i < expected.loops[k].points.length; i++) {
          nearXY(actual.loops[k].points[i], expected.loops[k].points[i], `${where}.loops[${k}][${i}]`);
        }
      }
      if (expected.fill.kind === 'lines') {
        near(deg360(actual.fill.angle), deg360(expected.fill.angle), `${where}.fill.angle`);
        near(actual.fill.spacing, expected.fill.spacing, `${where}.fill.spacing`);
      }
      return;
    case 'insert':
      assert.equal(actual.block, expected.block, `${where}.block`);
      nearXY(actual.at, expected.at, `${where}.at`);
      near(actual.scale ?? 1, expected.scale ?? 1, `${where}.scale`);
      near(deg360(actual.rotation ?? 0), deg360(expected.rotation ?? 0), `${where}.rotation`);
      return;
    case 'dimension':
      assert.equal(actual.geometry.kind, expected.geometry.kind, `${where}.geometry.kind`);
      assert.equal(actual.text, expected.text, `${where}.text`);
      nearXY(actual.textAt, expected.textAt, `${where}.textAt`);
      assert.equal(actual.suppressExtension, expected.suppressExtension, `${where}.suppressExtension`);
      assert.equal(actual.block.length, expected.block.length, `${where}.block.length`);
      if (expected.measurement !== undefined && expected.geometry.kind !== 'angular') {
        near(actual.measurement, expected.measurement, `${where}.measurement`);
      }
      return;
  }
}

test('DXF import: AC1015 and R12 conformance suite roundtrips losslessly (text & Windows-1252 bytes)', () => {
  const dirs = readdirSync(CONFORMANCE_ROOT, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .sort();
  assert.ok(dirs.length >= 4, 'expected committed r11b conformance cases');
  for (const name of dirs) {
    const dir = join(CONFORMANCE_ROOT, name);
    const caseDef = JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8'));
    for (const { document: doc, options } of caseRuns(caseDef, dir)) {
      const version = options.version ?? 'AC1015';
      const written = writeDxf(doc, options);
      const parsedText = parseDxf(written.text);
      const parsedBytes = parseDxf(written.bytes);

      assert.equal(parsedText.report.contract, DXF_IMPORTER_VERSION);
      assert.equal(parsedText.report.acadVersion, version);
      assert.equal(parsedBytes.report.encoding, 'windows-1252');
      assert.deepEqual(parsedBytes.document, parsedText.document, `${name} (${version}): bytes vs text mismatch`);
      assert.equal(parsedText.warnings.length, 0, `${name} (${version}): unexpected warnings`);

      if (version === 'AC1015') {
        assert.equal(parsedText.document.units, doc.units, `${name}: units`);
        assert.equal(parsedText.document.entities.length, doc.entities.length, `${name}: entity count`);
        for (let i = 0; i < doc.entities.length; i++) {
          compareEntities(doc.entities[i], parsedText.document.entities[i], `${name}[${i}]`);
        }
        // Double roundtrip: writeDxf(parsed.document) must succeed and parse back identically.
        const reWritten = writeDxf(parsedText.document, options);
        const reParsed = parseDxf(reWritten.bytes);
        assert.equal(reParsed.document.entities.length, doc.entities.length, `${name}: double roundtrip count`);
        for (let i = 0; i < doc.entities.length; i++) {
          compareEntities(doc.entities[i], reParsed.document.entities[i], `${name}.re[${i}]`);
        }
      } else {
        // R12 expands MTEXT/HATCH and approximates ELLIPSE/SPLINE as POLYLINE; every parsed entity must still re-write cleanly.
        assert.ok(parsedText.document.entities.length >= doc.entities.length, `${name} (R12): entity count`);
        const reWritten = writeDxf(parsedText.document, { version: 'AC1009' });
        const reParsed = parseDxf(reWritten.text);
        assert.equal(reParsed.document.entities.length, parsedText.document.entities.length, `${name} (R12): re-roundtrip count`);
      }
    }
  }
});

test('DXF import: decodeDxfText reverses control codes, Unicode escapes, MTEXT escapes, and inline formatting', () => {
  assert.equal(decodeDxfText('%%c12.5 %%p0.05 90%%d 100%%%'), 'Ø12.5 ±0.05 90° 100%');
  assert.equal(decodeDxfText('\\U+D55C\\U+AE00 \\U+03A9'), '한글 Ω');
  assert.equal(decodeDxfText('a\\\\b\\{c\\}d\\Pe', true), 'a\\b{c}d\ne');
  assert.equal(decodeDxfText('{\\fArial|b1;\\H2.5x;\\C1;DRILL \\S1/2; IN\\PNOTE}', true), 'DRILL 1/2 IN\nNOTE');
});

test('DXF import: UTF-8 BOM AC1027 file, OCS flipped extrusion, paper-space filtering, and unknown entities', () => {
  const raw = [
    '  0', 'SECTION', '  2', 'HEADER',
    '  9', '$ACADVER', '  1', 'AC1027',
    '  9', '$INSUNITS', ' 70', '4',
    '  0', 'ENDSEC',
    '  0', 'SECTION', '  2', 'ENTITIES',
    // Normal circle on model space
    '  0', 'CIRCLE', '  8', 'OUTLINE', ' 10', '10.0', ' 20', '20.0', ' 40', '5.0',
    // Flipped extrusion (0, 0, -1) arc: OCS (10, 20) -> WCS (-10, 20), start 0..90 -> 90..180
    '  0', 'ARC', '  8', 'OUTLINE', ' 10', '10.0', ' 20', '20.0', ' 40', '4.0', ' 50', '0.0', ' 51', '90.0', '230', '-1.0',
    // Paper-space line (67 = 1)
    '  0', 'LINE', ' 67', '1', '  8', 'TITLE', ' 10', '0', ' 20', '0', ' 11', '100', ' 21', '0',
    // Unsupported entity (VIEWPORT)
    '  0', 'VIEWPORT', '  8', '0', ' 10', '0', ' 20', '0',
    // UTF-8 text (Korean label)
    '  0', 'TEXT', '  8', 'NOTES', ' 10', '5', ' 20', '5', ' 40', '3', '  1', '브래킷 Ø10',
    '  0', 'ENDSEC',
    '  0', 'EOF', '',
  ].join('\r\n');
  const utf8WithBom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(raw)]);

  const res = parseDxf(utf8WithBom);
  assert.equal(res.report.encoding, 'utf-8');
  assert.equal(res.report.acadVersion, 'AC1027');
  assert.equal(res.document.units, 'mm');
  // Paper-space line and VIEWPORT skipped by default -> 3 model-space entities.
  assert.equal(res.document.entities.length, 3);
  assert.equal(res.report.skippedEntities.VIEWPORT, 1);
  assert.equal(res.warnings.length, 1);

  const arc = res.document.entities[1];
  assert.equal(arc.type, 'arc');
  nearXY(arc.center, [-10, 20], 'flipped OCS arc center');
  near(arc.start, 90, 'flipped OCS arc start');
  near(arc.end, 180, 'flipped OCS arc end');

  const label = res.document.entities[2];
  assert.equal(label.type, 'text');
  assert.equal(label.text, '브래킷 Ø10');

  // includePaperSpace: true picks up the paper-space LINE.
  const withPaper = parseDxf(utf8WithBom, { includePaperSpace: true });
  assert.equal(withPaper.document.entities.length, 4);

  // strict: true refuses VIEWPORT with UNSUPPORTED.
  assert.throws(() => parseDxf(utf8WithBom, { strict: true }), err => isDxfImportError(err) && err.code === 'UNSUPPORTED');
});

test('DXF import: fit-point-only SPLINE interpolates every fit point accurately', () => {
  const fitPts = [[0, 0], [10, 12], [25, 8], [40, 22], [55, 5]];
  const lines = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'SPLINE', '8', 'CURVE', '70', '8', '71', '3', '74', String(fitPts.length),
    ...fitPts.flatMap(([x, y]) => ['11', String(x), '21', String(y), '31', '0']),
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n');

  const parsed = parseDxf(lines);
  assert.equal(parsed.document.entities.length, 1);
  const sp = parsed.document.entities[0];
  assert.equal(sp.type, 'spline');
  assert.equal(sp.degree, 3);
  assert.equal(sp.control.length, fitPts.length);
  assert.equal(sp.knots.length, fitPts.length + 4);

  // Endpoints interpolate exactly; curve passes near every interior fit point at its chord parameter.
  nearXY(sp.control[0], fitPts[0], 'spline start');
  nearXY(sp.control[sp.control.length - 1], fitPts[fitPts.length - 1], 'spline end');

  let total = 0;
  const chordU = [0];
  for (let i = 1; i < fitPts.length; i++) {
    total += Math.hypot(fitPts[i][0] - fitPts[i - 1][0], fitPts[i][1] - fitPts[i - 1][1]);
    chordU.push(total);
  }
  const sketch = dxfToSketchCurves(parsed);
  assert.equal(sketch.curves.length, 1);
  const c = sketch.curves[0];
  assert.equal(c.kind, 'nurbs');
  const weights = new Array(c.controlPoints.length).fill(1);
  const nurbsCurve = { degree: c.degree, knots: c.knots, controlPoints: c.controlPoints, weights };
  for (let i = 0; i < fitPts.length; i++) {
    const u = chordU[i] / total;
    const ev = evaluateNurbs2D2(nurbsCurve, u);
    nearXY(ev.point, fitPts[i], `interpolated fit point ${i}`, 1e-8);
  }
});

test('DXF import -> sketch curves: inch-to-mm scaling, layer filtering, INSERT expansion, and exact NURBS ellipse', () => {
  const doc = {
    units: 'in',
    layers: [{ name: 'OUTLINE' }, { name: 'HOLES' }, { name: 'NOTES' }],
    blocks: [
      {
        name: 'BOLT_HOLE',
        base: [0, 0],
        entities: [{ type: 'circle', layer: 'HOLES', center: [0, 0], radius: 0.125 }],
      },
    ],
    entities: [
      // 4 in × 2 in plate on OUTLINE (scrambled order & reversed direction to verify auto-chaining!)
      { type: 'line', layer: 'OUTLINE', a: [4, 2], b: [0, 2] },
      { type: 'line', layer: 'OUTLINE', a: [0, 0], b: [4, 0] },
      { type: 'line', layer: 'OUTLINE', a: [0, 2], b: [0, 0] },
      { type: 'line', layer: 'OUTLINE', a: [4, 2], b: [4, 0] }, // reversed!
      // Two bolt holes placed via INSERT blocks
      { type: 'insert', layer: 'HOLES', block: 'BOLT_HOLE', at: [0.5, 1.0] },
      { type: 'insert', layer: 'HOLES', block: 'BOLT_HOLE', at: [3.5, 1.0], scale: 2 },
      // Central ellipse hole on HOLES
      { type: 'ellipse', layer: 'HOLES', center: [2.0, 1.0], major: [0.5, 0], ratio: 0.5, start: 0, end: 2 * Math.PI },
      // Construction note on NOTES (should be ignored when filtering OUTLINE + HOLES)
      { type: 'line', layer: 'NOTES', a: [-1, -1], b: [5, -1] },
      { type: 'text', layer: 'NOTES', at: [0, -0.5], height: 0.2, text: '4x2 INCH PLATE' },
    ],
  };

  const dxf = writeDxf(doc, { version: 'AC1015' });
  const sketch = dxfToSketchCurves(dxf.bytes, { layers: ['OUTLINE', 'HOLES'] });

  assert.equal(sketch.units, 'mm');
  near(sketch.scaleApplied, 25.4, 'inch to mm scale');
  assert.equal(sketch.openPaths.length, 0, 'all filtered geometry should form closed loops');
  assert.equal(sketch.profiles.length, 1, 'one outer plate profile');
  assert.equal(sketch.profiles[0].holes.length, 3, 'two bolt holes + one ellipse hole');

  // Verify exact NURBS ellipse accuracy against analytical ellipse in mm: center (50.8, 25.4), rx=12.7, ry=6.35
  const ellipseCurves = sketch.curves.filter(c => c.sourceType === 'ELLIPSE');
  assert.equal(ellipseCurves.length, 4, 'full ellipse splits into 4 exact 90-degree rational quadratic NURBS');
  for (const ec of ellipseCurves) {
    assert.equal(ec.kind, 'nurbs');
    const nurbsCurve = { degree: ec.degree, knots: ec.knots, controlPoints: ec.controlPoints, weights: ec.weights };
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const pt = evaluateNurbs2D2(nurbsCurve, u).point;
      const lhs = ((pt[0] - 50.8) / 12.7) ** 2 + ((pt[1] - 25.4) / 6.35) ** 2;
      near(lhs, 1, `ellipse implicit equation at u=${u}`, 1e-12);
    }
  }

  // Extrude the imported inch DXF directly into a 3D mm B-rep solid!
  const thickness = 10;
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: sketch.profiles[0].outer,
        holes: sketch.profiles[0].holes,
      },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: thickness },
    ],
  });
  const solid = outputOf(part, 'plate');
  const audit = checkBrep(solid.brep, { strict: true });
  assert.equal(audit.valid, true, `imported DXF solid failed strict B-rep check: ${JSON.stringify(audit)}`);

  const expectedAreaMm2 =
    (4 * 25.4) * (2 * 25.4)
    - Math.PI * (0.125 * 25.4) ** 2
    - Math.PI * (0.25 * 25.4) ** 2
    - Math.PI * (0.5 * 25.4) * (0.25 * 25.4);
  near(brepMassProperties(solid.brep, 1).volume, expectedAreaMm2 * thickness, 'extruded DXF plate volume (mm^3)', 1e-4);
});

test('DXF import -> 3D B-rep: rounded-corner flange with bulged slot & bolt holes (LINE+ARC+LWPOLYLINE+CIRCLE+INSERT)', () => {
  // 100×60 mm plate with R10 filleted corners authored as individual LINE + ARC entities (like QCAD/AutoCAD),
  // a central Ø24 bore, 4× Ø8 bolt holes from an INSERT block, and a bulged stadium slot LWPOLYLINE.
  const W = 100, H = 60, R = 10;
  const slotL = 16, slotR = 4; // straight length 16, end radius 4, centered at (22, 30)
  const doc = {
    units: 'mm',
    layers: [{ name: 'PROFILE' }, { name: 'CUTOUTS' }],
    blocks: [
      { name: 'M8_CLEARANCE', entities: [{ type: 'circle', layer: 'CUTOUTS', center: [0, 0], radius: 4 }] },
    ],
    entities: [
      // Outer boundary as 4 LINEs + 4 ARCs (intentionally shuffled)
      { type: 'line', layer: 'PROFILE', a: [R, 0], b: [W - R, 0] },
      { type: 'arc', layer: 'PROFILE', center: [W - R, R], radius: R, start: 270, end: 360 },
      { type: 'line', layer: 'PROFILE', a: [W, R], b: [W, H - R] },
      { type: 'arc', layer: 'PROFILE', center: [W - R, H - R], radius: R, start: 0, end: 90 },
      { type: 'line', layer: 'PROFILE', a: [W - R, H], b: [R, H] },
      { type: 'arc', layer: 'PROFILE', center: [R, H - R], radius: R, start: 90, end: 180 },
      { type: 'line', layer: 'PROFILE', a: [0, H - R], b: [0, R] },
      { type: 'arc', layer: 'PROFILE', center: [R, R], radius: R, start: 180, end: 270 },
      // Central bore
      { type: 'circle', layer: 'CUTOUTS', center: [50, 30], radius: 12 },
      // Stadium slot with bulge = 1 (180° semicircles) at right side (x = 78, y = 30)
      {
        type: 'lwpolyline',
        layer: 'CUTOUTS',
        closed: true,
        points: [
          [78 - slotR, 30 - slotL / 2],
          [78 + slotR, 30 - slotL / 2],
          [78 + slotR, 30 + slotL / 2],
          [78 - slotR, 30 + slotL / 2],
        ],
        bulges: [1, 0, 1, 0], // Wait: bottom arc from left->right CCW goes down (convex outward), top arc right->left CCW goes up!
      },
      // 4 corner bolt holes via INSERT
      { type: 'insert', layer: 'CUTOUTS', block: 'M8_CLEARANCE', at: [12, 12] },
      { type: 'insert', layer: 'CUTOUTS', block: 'M8_CLEARANCE', at: [88, 12] },
      { type: 'insert', layer: 'CUTOUTS', block: 'M8_CLEARANCE', at: [88, 48] },
      { type: 'insert', layer: 'CUTOUTS', block: 'M8_CLEARANCE', at: [12, 48] },
    ],
  };

  // Test BOTH AC1015 and R12!
  for (const version of ['AC1015', 'AC1009']) {
    const written = writeDxf(doc, { version });
    const sketch = dxfToSketchCurves(written.bytes, {
      importOptions: { defaultUnits: 'mm' },
    });
    assert.equal(sketch.openPaths.length, 0, `${version}: no open paths`);
    assert.equal(sketch.profiles.length, 1, `${version}: 1 outer profile`);
    assert.equal(sketch.profiles[0].outer.length, 8, `${version}: 4 lines + 4 corner arcs`);
    assert.equal(sketch.profiles[0].holes.length, 6, `${version}: 1 bore + 1 slot + 4 bolt holes`);

    const height = 12;
    const part = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'loop', segments: sketch.profiles[0].outer, holes: sketch.profiles[0].holes },
        { id: 'flange', kind: 'extrude', sketch: 'sk', height },
      ],
    });
    const solid = outputOf(part, 'flange');
    const audit = checkBrep(solid.brep, { strict: true });
    assert.equal(audit.valid, true, `${version}: flange strict B-rep check failed`);

    const outerArea = W * H - (4 - Math.PI) * R * R;
    const boreArea = Math.PI * 12 * 12;
    const slotArea = slotL * (2 * slotR) + Math.PI * slotR * slotR;
    const boltsArea = 4 * Math.PI * 4 * 4;
    near(brepMassProperties(solid.brep, 1).volume, (outerArea - boreArea - slotArea - boltsArea) * height, `${version}: exact flange volume`, 1e-4);
  }
});

test('DXF import -> 3D B-rep: closed SPLINE outer contour with circular hole extrudes cleanly', () => {
  // Smooth closed quadratic NURBS cam lobe with an inner circular bore
  const doc = {
    units: 'mm',
    entities: [
      {
        type: 'spline',
        degree: 2,
        knots: [0, 0, 0, 0.25, 0.5, 0.75, 1, 1, 1],
        control: [
          [40, 0],
          [38, 28],
          [0, 32],
          [-32, 20],
          [-32, -20],
          [40, 0],
        ],
      },
      { type: 'circle', center: [0, 0], radius: 8 },
    ],
  };
  const dxf = writeDxf(doc, { version: 'AC1015' });
  const sketch = dxfToSketchCurves(dxf.text);
  assert.equal(sketch.profiles.length, 1);
  assert.equal(sketch.profiles[0].holes.length, 1);

  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'loop', segments: sketch.profiles[0].outer, holes: sketch.profiles[0].holes },
      { id: 'cam', kind: 'extrude', sketch: 'sk', height: 8 },
    ],
  });
  const solid = outputOf(part, 'cam');
  const audit = checkBrep(solid.brep, { strict: true });
  assert.equal(audit.valid, true, 'spline cam solid must pass strict B-rep check');
  const camVolume = brepMassProperties(solid.brep, 1).volume;
  assert.ok(camVolume > 10000, `expected positive cam volume, got ${camVolume}`);
});

test('DXF import: typed refusals on malformed, truncated, binary, cyclic, and over-budget inputs', () => {
  assert.throws(() => parseDxf(''), err => isDxfImportError(err) && err.code === 'EMPTY_INPUT');
  assert.throws(() => parseDxf(new Uint8Array(0)), err => isDxfImportError(err) && err.code === 'EMPTY_INPUT');
  assert.throws(() => parseDxf('AutoCAD Binary DXF\r\n\x1a\x00'), err => isDxfImportError(err) && err.code === 'UNSUPPORTED');
  assert.throws(() => parseDxf('not-a-code\nSECTION\n'), err => isDxfImportError(err) && err.code === 'INVALID_FORMAT');
  assert.throws(() => parseDxf('0\nEOF\n'), err => isDxfImportError(err) && err.code === 'INVALID_FORMAT');
  assert.throws(() => parseDxf('0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n'), err => isDxfImportError(err) && err.code === 'TRUNCATED_DATA');
  assert.throws(() => parseDxf('0\nSECTION\n2\nENTITIES\n0\nLINE\n10\nNaN\n0\nENDSEC\n0\nEOF\n'), err => isDxfImportError(err) && err.code === 'NOT_FINITE');
  assert.throws(() => parseDxf('0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n10\n0\n20\n0\n40\n-5\n0\nENDSEC\n0\nEOF\n'), err => isDxfImportError(err) && err.code === 'BAD_ENTITY');
  assert.throws(
    () => parseDxf([
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '2', 'A', '10', '0', '20', '0',
      '0', 'INSERT', '2', 'B', '10', '0', '20', '0',
      '0', 'ENDBLK',
      '0', 'BLOCK', '2', 'B', '10', '0', '20', '0',
      '0', 'INSERT', '2', 'A', '10', '0', '20', '0',
      '0', 'ENDBLK',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n')),
    err => isDxfImportError(err) && err.code === 'BLOCK_CYCLE',
  );
  assert.throws(
    () => parseDxf('0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n1\n21\n0\n0\nENDSEC\n0\nEOF\n', { maxPairs: 3 }),
    err => isDxfImportError(err) && err.code === 'BUDGET',
  );
});

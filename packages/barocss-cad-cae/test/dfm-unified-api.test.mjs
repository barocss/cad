import test from 'node:test';
import assert from 'node:assert/strict';
import { part, sketch, Plane } from '@barocss/cad/api';
import { evaluateCadPart } from '@barocss/cad';
import { transformBrep } from '@barocss/cad/brep';
import { analyzeDfm, DFM_PROCESS_DEFAULTS } from '../src/analysis/dfm.js';

test('DFM Oracle 1 — Wall Thickness & CNC 3-Axis / 5-Axis (sharp vs filleted pocket, deep hole L/D, thin wall)', () => {
  // 1a. Violated CNC part: thin 0.5 mm wall shelled open box with sharp 0 mm internal pocket corners
  const badCnc = part('bad-cnc-pocket')
    .box({ w: 60, d: 40, h: 20 })
    .subtract(t => t.box({ w: 30, d: 20, h: 14, x: 15, y: 10, z: 6 }));
  const badRes = analyzeDfm(badCnc, { process: 'cnc-3axis', minToolRadiusMm: 2.0 });
  assert.equal(badRes.ok, true);
  assert.equal(badRes.pass, false, 'sharp internal pocket corners should fail CNC 3-axis DFM');
  assert.ok(badRes.findings.some(f => f.code === 'CNC_SHARP_INTERNAL_CORNER'), 'expected CNC_SHARP_INTERNAL_CORNER');
  assert.ok(badRes.manufacturabilityScore < 90);

  // 1b. Good CNC part: solid plate with R3 vertical outer corners, Ø8 through hole (L/D = 1.5), no sharp internal corners
  const goodCnc = part('good-cnc-plate')
    .box({ w: 60, d: 40, h: 12 })
    .fillet(b => b.edges().vertical(), { radius: 4 })
    .hole(b => b.faces().top(), { d: 8, x: 30, y: 20 });
  const goodRes = analyzeDfm(goodCnc, { process: 'cnc-3axis', minToolRadiusMm: 2.0 });
  assert.equal(goodRes.ok, true);
  assert.equal(goodRes.pass, true, `good CNC part should pass, got findings: ${JSON.stringify(goodRes.findings)}`);
  assert.equal(goodRes.manufacturabilityScore, 100);
  assert.ok(goodRes.manufacturabilityScore > badRes.manufacturabilityScore);

  // 1c. Thin-wall violation on 0.5 mm shelled enclosure
  const thinShell = part('thin-shell')
    .box({ w: 40, d: 30, h: 16 })
    .shell(b => b.faces().top(), { t: 0.5 });
  const thinRes = analyzeDfm(thinShell, { process: 'cnc-3axis', minWallMm: 1.0 });
  assert.ok(thinRes.metrics.minWallMm < 0.7, `expected minWallMm ~0.5, got ${thinRes.metrics.minWallMm}`);
  assert.ok(thinRes.findings.some(f => f.code === 'THIN_WALL'), 'expected THIN_WALL finding');

  // 1d. Deep high-L/D hole violation on CNC 3-axis (Ø3 mm × 24 mm deep -> L/D = 8 > 4) vs CNC 5-axis (limit 6)
  const deepHole = part('deep-hole')
    .box({ w: 30, d: 30, h: 24 })
    .hole(b => b.faces().top(), { d: 3, x: 15, y: 15 });
  const deepRes3 = analyzeDfm(deepHole, { process: 'cnc-3axis' });
  const deepRes5 = analyzeDfm(deepHole, { process: 'cnc-5axis' });
  assert.ok(deepRes3.findings.some(f => f.code === 'CNC_DEEP_HOLE_LD'));
  assert.ok(deepRes5.findings.some(f => f.code === 'CNC_DEEP_HOLE_LD'));
  assert.ok(deepRes5.quote.unitPriceUsd > 0 && deepRes3.quote.unitPriceUsd > 0);
});

test('DFM Oracle 2 — Injection Molding (0° vertical walls vs 3° drafted thin-wall enclosure)', () => {
  // 2a. Violated: 0° vertical walls + thick solid block
  const zeroDraft = part('mold-zero-draft').box({ w: 50, d: 40, h: 20 });
  const badMold = analyzeDfm(zeroDraft, { process: 'injection-mold', pullDirection: [0, 0, 1], minDraftDeg: 1.5 });
  assert.equal(badMold.pass, false);
  assert.ok(badMold.findings.some(f => f.code === 'MOLD_ZERO_DRAFT'), 'expected MOLD_ZERO_DRAFT');
  assert.ok(badMold.findings.some(f => f.code === 'MOLD_THICK_WALL'), 'expected MOLD_THICK_WALL on solid 20 mm block');
  assert.ok((badMold.metrics.worstDraftDeg ?? 99) < 0.1);

  // 2b. Good: 3° drafted 2.5 mm uniform-wall shelled enclosure
  const base = part('mold-good').box({ w: 50, d: 40, h: 20 });
  const goodMoldPart = base
    .draft(base.faces().vertical().planar(), { angle: 3 })
    .shell(b => b.faces().top(), { t: 2.5 });
  const goodMold = analyzeDfm(goodMoldPart, { process: 'injection-mold', pullDirection: [0, 0, 1], minDraftDeg: 1.5 });
  assert.equal(goodMold.pass, true, `expected 3° drafted shelled mold part to pass, got: ${JSON.stringify(goodMold.findings)}`);
  assert.ok((goodMold.metrics.worstDraftDeg ?? 0) >= 2.5, `expected draft >= 2.5°, got ${goodMold.metrics.worstDraftDeg}`);
  assert.ok(goodMold.manufacturabilityScore > badMold.manufacturabilityScore);
  assert.ok(goodMold.quote.toolingUsd > 0, 'injection mold quote must include tooling cost');
});

test('DFM Oracle 3 — 3D Printing FDM & SLA (60° overhang violation vs 30° self-supporting overhang)', () => {
  // 3a. Violated: inverted trapezoidal prism with 60° overhang from vertical (tan(60°) = 1.732 -> dx = 17.32 over dz = 10)
  const steepOverhang = part('overhang-60').extrude(
    sketch(Plane.XZ).polygon([[0, 0], [20, 0], [37.32, 10], [-17.32, 10]]),
    { h: 20 },
  );
  const badFdm = analyzeDfm(steepOverhang, { process: 'fdm-3dp', buildDirection: [0, 0, 1], maxOverhangDeg: 45 });
  const badSla = analyzeDfm(steepOverhang, { process: 'sla-3dp', buildDirection: [0, 0, 1], maxOverhangDeg: 45 });
  assert.equal(badFdm.pass, false, '60° overhang should fail FDM 45° limit');
  assert.ok(badFdm.findings.some(f => f.code === 'PRINT_OVERHANG'));
  assert.ok(badSla.findings.some(f => f.code === 'PRINT_OVERHANG'));
  assert.ok((badFdm.metrics.worstOverhangDeg ?? 0) > 55 && (badFdm.metrics.worstOverhangDeg ?? 0) < 65);

  // 3b. Good: 30° self-supporting flare from vertical (tan(30°) = 0.577 -> dx = 5.77 over dz = 10)
  const mildOverhang = part('overhang-30').extrude(
    sketch(Plane.XZ).polygon([[0, 0], [20, 0], [25.77, 10], [-5.77, 10]]),
    { h: 20 },
  );
  const goodFdm = analyzeDfm(mildOverhang, { process: 'fdm-3dp', buildDirection: [0, 0, 1], maxOverhangDeg: 45 });
  assert.equal(goodFdm.pass, true, `30° overhang should pass FDM 45° limit, got: ${JSON.stringify(goodFdm.findings)}`);
  assert.ok((goodFdm.metrics.worstOverhangDeg ?? 99) < 35);
  assert.ok(goodFdm.manufacturabilityScore > badFdm.manufacturabilityScore);
});

test('DFM Oracle 4 — Sheet Metal (hole-to-edge clearance violation vs safe punched plate + sharp bend detection)', () => {
  // 4a. Violated: 2 mm thick plate with Ø6 mm hole only 1 mm from edge (< 1.5*t = 3 mm)
  const badSheet = part('bad-sheet-hole')
    .box({ w: 80, d: 50, h: 2 })
    .hole(b => b.faces().top(), { d: 6, x: 4, y: 25 }); // center x=4, r=3 -> edge web = 1.0 mm < 3.0 mm!
  const badSheetRes = analyzeDfm(badSheet, { process: 'sheet-metal' });
  assert.equal(badSheetRes.pass, false);
  assert.ok(badSheetRes.findings.some(f => f.code === 'SHEET_HOLE_EDGE_CLEARANCE'));

  // 4b. Good: 2 mm thick plate with Ø8 mm hole 20 mm from nearest edge (> 3 mm)
  const goodSheet = part('good-sheet-plate')
    .box({ w: 80, d: 50, h: 2 })
    .hole(b => b.faces().top(), { d: 8, x: 40, y: 25 });
  const goodSheetRes = analyzeDfm(goodSheet, { process: 'sheet-metal' });
  assert.equal(goodSheetRes.pass, true, `safe sheet plate should pass, got: ${JSON.stringify(goodSheetRes.findings)}`);
  assert.ok(goodSheetRes.manufacturabilityScore > badSheetRes.manufacturabilityScore);

  // 4c. Sharp 0 mm internal L-bracket bend detection
  const sharpL = part('sharp-l-bracket')
    .box({ w: 60, d: 40, h: 2 })
    .union(t => t.box({ w: 2, d: 40, h: 25, x: 0, y: 0, z: 2 }));
  const sharpLRes = analyzeDfm(sharpL, { process: 'sheet-metal' });
  assert.ok(sharpLRes.findings.some(f => f.code === 'SHEET_SHARP_INTERNAL_BEND'));
});

test('DFM Oracle 5 — Structured Manufacturing Quote & Deterministic 1 / 10 / 100 Quantity Tier Monotonicity', () => {
  const bracket = part('quote-bracket')
    .box({ w: 80, d: 50, h: 12 })
    .hole(b => b.faces().top(), { d: 10, x: 40, y: 25 });

  for (const process of Object.keys(DFM_PROCESS_DEFAULTS)) {
    const r = analyzeDfm(bracket, { process, quantity: 10 });
    assert.equal(r.ok, true);
    assert.equal(r.quote.quantity, 10);
    assert.ok(r.quote.partVolumeMm3 > 0);
    assert.ok(r.quote.stockVolumeMm3 >= r.quote.partVolumeMm3);
    assert.ok(r.quote.buyToFlyRatio >= 1);
    assert.ok(r.quote.cycleTimeMinutes > 0);
    assert.ok(r.quote.unitPriceUsd > 0);
    assert.ok(r.quote.totalPriceUsd >= r.quote.unitPriceUsd);
    assert.deepEqual(r.quote.tiers.map(t => t.quantity), [1, 10, 100]);
    const [t1, t10, t100] = r.quote.tiers;
    assert.ok(
      t1.unitPriceUsd >= t10.unitPriceUsd && t10.unitPriceUsd >= t100.unitPriceUsd,
      `${process}: expected monotonic unit price tiers, got [${t1.unitPriceUsd}, ${t10.unitPriceUsd}, ${t100.unitPriceUsd}]`,
    );
  }
});

test('DFM Oracle 6 — Unknown material ID throws descriptive RangeError instead of TypeError', () => {
  const plate = part('mat-guard-plate').box({ w: 40, d: 30, h: 4 });
  assert.throws(
    () => analyzeDfm(plate, { process: 'sheet-metal', material: 'unknown-alloy-9999' }),
    (err) => err instanceof RangeError && /Unknown DFM material/.test(err.message),
  );
});

test('#5188 CNC_DEEP_POCKET detects 22:1 deep narrow slots along +Z, +X, and +Y pullDirections', () => {
  // 50x50x50 block with 44 mm deep x 2x2 mm slot along +X (floor at x=6, opening at x=50)
  const partX = part('deep-slot-x')
    .box({ w: 50, d: 50, h: 50, x: 0, y: -25, z: -25 })
    .subtract(t => t.box({ w: 46, d: 2, h: 2, x: 6, y: -1, z: -1 }));
  const repX = analyzeDfm(partX, { process: 'cnc-3axis', pullDirection: [1, 0, 0], maxPocketAspect: 4.0 });
  const deepX = repX.findings.filter(f => f.code === 'CNC_DEEP_POCKET');
  assert.equal(deepX.length, 1, `expected 1 CNC_DEEP_POCKET along +X, got ${JSON.stringify(repX.findings)}`);
  assert.equal(deepX[0].severity, 'error');
  assert.ok(Math.abs(deepX[0].measured - 22) < 0.5, `expected measured aspect ~22, got ${deepX[0].measured}`);

  // 50x50x50 block with 44 mm deep x 2x2 mm slot along +Y (floor at y=6, opening at y=50)
  const partY = part('deep-slot-y')
    .box({ w: 50, d: 50, h: 50, x: -25, y: 0, z: -25 })
    .subtract(t => t.box({ w: 2, d: 46, h: 2, x: -1, y: 6, z: -1 }));
  const repY = analyzeDfm(partY, { process: 'cnc-3axis', pullDirection: [0, 1, 0], maxPocketAspect: 4.0 });
  const deepY = repY.findings.filter(f => f.code === 'CNC_DEEP_POCKET');
  assert.equal(deepY.length, 1, `expected 1 CNC_DEEP_POCKET along +Y, got ${JSON.stringify(repY.findings)}`);
  assert.equal(deepY[0].severity, 'error');
  assert.ok(Math.abs(deepY[0].measured - 22) < 0.5, `expected measured aspect ~22, got ${deepY[0].measured}`);

  // 36.87-deg tilted plain box (normal [0.6, 0, 0.8]) must NOT emit false CNC_UNDERCUT_3AXIS or CNC_DEEP_POCKET
  const rotY3687 = { matrix: [0.8, 0, 0.6, 0, 1, 0, -0.6, 0, 0.8] };
  const tiltedDir = [0.6, 0, 0.8];
  const plainBrep = evaluateCadPart(part('plain-tilted-box').box({ w: 120, d: 40, h: 20 }).doc).outputs[0].brep;
  const plainTilted = transformBrep(plainBrep, rotY3687);
  const repPlain = analyzeDfm(plainTilted, { process: 'cnc-3axis', pullDirection: tiltedDir, maxPocketAspect: 4.0 });
  assert.equal(repPlain.findings.filter(f => f.code === 'CNC_UNDERCUT_3AXIS').length, 0, `plain tilted box must not trigger CNC_UNDERCUT_3AXIS: ${JSON.stringify(repPlain.findings)}`);
  assert.equal(repPlain.findings.filter(f => f.code === 'CNC_DEEP_POCKET').length, 0);

  // 36.87-deg tilted 120x40x20 plate with shallow 10x10x10 pocket (true aspect = 1.0:1 < 4.0:1) must NOT trigger CNC_DEEP_POCKET
  const shallowBrep = evaluateCadPart(
    part('tilted-shallow-pocket')
      .box({ w: 120, d: 40, h: 20 })
      .subtract(t => t.box({ w: 10, d: 10, h: 12, x: 55, y: 15, z: 10 }))
      .doc,
  ).outputs[0].brep;
  const tiltedShallow = transformBrep(shallowBrep, rotY3687);
  const repShallow = analyzeDfm(tiltedShallow, { process: 'cnc-3axis', pullDirection: tiltedDir, maxPocketAspect: 4.0 });
  assert.equal(repShallow.findings.filter(f => f.code === 'CNC_DEEP_POCKET').length, 0, `shallow 1:1 tilted pocket must not trigger CNC_DEEP_POCKET: ${JSON.stringify(repShallow.findings)}`);
});

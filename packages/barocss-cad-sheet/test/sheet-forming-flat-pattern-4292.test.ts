import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep } from '@barocss/cad';
import { registerCadSheetOperations, flatPatternOf, flatPatternDxf } from '../src/index.ts';

registerCadSheetOperations();

const makeFlatSheet = (extraFeature: Record<string, unknown>) =>
  evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [140, 100] },
      { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.4 },
      extraFeature,
    ],
  }).outputs[0];

test('#4292: all 7 planar sheet forming features register in sheet.forms and unfold cleanly via flatPatternOf + DXF', () => {
  const cases: readonly [string, Record<string, unknown>][] = [
    ['louver', { id: 'lv', kind: 'sheet-louver', target: 'base', face: 'base.top', center: [70, 50], length: 30, width: 10, height: 5 }],
    ['dimple', { id: 'dm', kind: 'sheet-dimple', target: 'base', face: 'base.top', center: [70, 50], size: 14, depth: 3 }],
    ['bridge-lance', { id: 'bl', kind: 'sheet-bridge-lance', target: 'base', face: 'base.top', center: [70, 50], length: 24, width: 8, height: 4 }],
    ['extruded-hole', { id: 'eh', kind: 'sheet-extruded-hole', target: 'base', face: 'base.top', center: [70, 50], innerDiameter: 8, height: 4 }],
    ['half-shear', { id: 'hs', kind: 'sheet-half-shear', target: 'base', face: 'base.top', center: [70, 50], diameter: 8, depth: 1 }],
    ['lance-tab', { id: 'lt', kind: 'sheet-lance-tab', target: 'base', face: 'base.top', center: [70, 50], length: 16, width: 10, bendAngle: 90 }],
    ['card-guide', { id: 'cg', kind: 'sheet-card-guide', target: 'base', face: 'base.top', center: [70, 50], length: 40, slotWidth: 2, railHeight: 5 }],
  ];

  for (const [expectedKind, feat] of cases) {
    const out = makeFlatSheet(feat);
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true, `${expectedKind} 3D strict valid`);
    assert.ok(out.sheet?.forms?.some((fm) => fm.kind === expectedKind), `${expectedKind} registered in sheet.forms`);

    const fp = flatPatternOf(out);
    assert.ok(fp.area > 10_000, `${expectedKind} flat pattern area (${fp.area})`);
    assert.ok(fp.forms?.some((fm) => fm.kind === expectedKind), `${expectedKind} projected onto flatPattern.forms`);

    const dxf = flatPatternDxf(fp);
    assert.ok(dxf.entities.length > 0, `${expectedKind} DXF entities generated`);
  }
});

test('#4292 follow-up: sheet-gusset (triangular & flat, stamped & solid) unfolds cleanly via flatPatternOf', () => {
  for (const [profile, stamped] of [
    ['triangular', true],
    ['triangular', false],
    ['flat', true],
  ] as const) {
    const out = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] },
        { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 3, kFactor: 0.44 },
        { id: 'fl', kind: 'sheet-flange', target: 'base', edge: 'base.side1|base.top', length: 50, angle: 90 },
        { id: 'g1', kind: 'sheet-gusset', target: 'fl', face: 'fl.bend.inner', width: 10, leg1: 14, leg2: 14, profile, stamped },
      ],
    }).outputs[0];

    assert.equal(checkBrep(out.brep, { strict: true }).valid, true, `gusset ${profile}/${stamped} strict valid`);
    assert.ok(out.sheet?.forms?.some((fm) => fm.kind === 'gusset'), `gusset registered in sheet.forms`);

    const fp = flatPatternOf(out);
    assert.ok(fp.area > 12_000, `gusset ${profile}/${stamped} flat pattern area (${fp.area})`);
    assert.equal(fp.bends.length, 1, `gusset ${profile}/${stamped} preserves bend report`);
    // #5312: bend gusset must project onto flat.forms and emit GUSSET annotation in DXF
    const gussetForm = fp.forms?.find((fm) => fm.kind === 'gusset');
    assert.ok(gussetForm, `gusset ${profile}/${stamped} must appear in flatPattern.forms`);
    assert.ok(gussetForm.outline.length >= 1, 'gusset flat footprint must have outline');
    const dxf = flatPatternDxf(fp);
    assert.ok(
      dxf.entities.some((e) => e.type === 'text' && /GUSSET\s+10×14/.test(e.text)),
      `expected GUSSET 10×14 DXF annotation`,
    );
  }
});

test('#5312: FlatBend SSOT deduction matches 90° T=2 R=2 K=0.5 (BD=3.288 mm) and burring emits BURRING + PILOT Ø (not rounded bead)', () => {
  const out = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 90] },
      { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.5 },
      { id: 'fl', kind: 'sheet-flange', target: 'base', edge: 'base.side1|base.top', length: 30, angle: 90 },
      { id: 'eh', kind: 'sheet-extruded-hole', target: 'fl', face: 'base.top', center: [60, 45], innerDiameter: 5, height: 4 },
    ],
  }).outputs[0];

  const fp = flatPatternOf(out);
  assert.equal(fp.bends.length, 1);
  const b = fp.bends[0];
  const expectedBA = (Math.PI / 2) * (2 + 0.5 * 2); // 4.712389 mm
  const expectedBD = 2 * (2 + 2) - expectedBA;      // 3.287611 mm (3.288)
  assert.ok(Math.abs(b.allowance - expectedBA) < 1e-6, `BA=${b.allowance} vs ${expectedBA}`);
  assert.ok(typeof b.deduction === 'number' && Math.abs(b.deduction - expectedBD) < 1e-6, `BD=${b.deduction} vs ${expectedBD}`);

  const burring = fp.forms?.find((fm) => fm.kind === 'extruded-hole');
  assert.ok(burring, 'extruded-hole must appear in flatPattern.forms');
  assert.ok(typeof burring.pilotHoleDiameter === 'number' && burring.pilotHoleDiameter > 0 && burring.pilotHoleDiameter < 5, `pilotHoleDiameter=${burring.pilotHoleDiameter}`);
  const dxf = flatPatternDxf(fp);
  assert.ok(
    dxf.entities.some((e) => e.type === 'text' && /BURRING Ø5×4 PILOT Ø/.test(e.text)),
    'DXF must annotate extruded-hole as BURRING Ø5×4 PILOT Ø..., not rounded bead',
  );
});

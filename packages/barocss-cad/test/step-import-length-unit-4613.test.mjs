import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrepError,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  importStep,
  importStepWithReport,
} from '../dist/index.js';
import { createBoxBrep, createCylinderBrep } from '../dist/api/index.js';

const MILLI_UNIT_RE = /#(\d+)=\(LENGTH_UNIT\(\)NAMED_UNIT\(\*\)SI_UNIT\(\.MILLI\.,\.METRE\.\)\);/;

function withInchUnits(step) {
  const m = step.match(MILLI_UNIT_RE);
  assert.ok(m, 'expected standard MILLI METRE LENGTH_UNIT in exported STEP');
  const id = m[1];
  return step.replace(
    MILLI_UNIT_RE,
    `#${id}=(CONVERSION_BASED_UNIT('INCH',#9997)LENGTH_UNIT()NAMED_UNIT(#9998));\n`
    + `#9997=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#9999);\n`
    + `#9998=DIMENSIONAL_EXPONENTS(1.0,0.0,0.0,0.0,0.0,0.0,0.0);\n`
    + `#9999=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));`,
  );
}

function withSiPrefix(step, prefixToken) {
  const m = step.match(MILLI_UNIT_RE);
  assert.ok(m, 'expected standard MILLI METRE LENGTH_UNIT in exported STEP');
  const id = m[1];
  return step.replace(
    MILLI_UNIT_RE,
    `#${id}=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(${prefixToken},.METRE.));`,
  );
}

test('#4613: importStep converts INCH CONVERSION_BASED_UNIT box (2" x 3" x 4") to exact mm', () => {
  const box = createBoxBrep(2, 3, 4);
  const step = withInchUnits(exportStep(box, { schema: 'AP242' }));
  const imported = importStep(step);
  const chk = checkBrep(imported, { strict: true });
  assert.equal(chk.valid, true, JSON.stringify(chk.issues));

  const expectedVol = 2 * 3 * 4 * 25.4 ** 3;
  const mass = brepMassProperties(imported, 1);
  assert.ok(
    Math.abs(mass.volume - expectedVol) / expectedVol < 1e-6,
    `expected INCH box volume ${expectedVol}, got ${mass.volume}`,
  );

  const report = importStepWithReport(step);
  assert.equal(report.validation.valid, true);
  const repMass = brepMassProperties(report.brep, 1);
  assert.ok(Math.abs(repMass.volume - expectedVol) / expectedVol < 1e-6);
});

test('#4613: importStep converts SI_UNIT .CENTI., .DECI., and metre ($) to exact mm', () => {
  const box = createBoxBrep(2, 3, 4);
  const baseStep = exportStep(box, { schema: 'AP242' });

  for (const [prefixToken, scale] of [['.CENTI.', 10], ['.DECI.', 100], ['$', 1000]]) {
    const step = withSiPrefix(baseStep, prefixToken);
    const imported = importStep(step);
    const chk = checkBrep(imported, { strict: true });
    assert.equal(chk.valid, true, `${prefixToken}: ${JSON.stringify(chk.issues)}`);
    const expectedVol = 24 * scale ** 3;
    const mass = brepMassProperties(imported, 1);
    assert.ok(
      Math.abs(mass.volume - expectedVol) / expectedVol < 1e-6,
      `${prefixToken}: expected ${expectedVol}, got ${mass.volume}`,
    );
  }
});

test('#4613: importStep scales analytic curved surfaces (cylinder R=1", H=2") in INCH units', () => {
  const cyl = createCylinderBrep(1, 2);
  const step = withInchUnits(exportStep(cyl, { schema: 'AP242' }));
  const imported = importStep(step);
  const chk = checkBrep(imported, { strict: true });
  assert.equal(chk.valid, true, JSON.stringify(chk.issues));

  const expectedVol = Math.PI * (25.4 ** 2) * (2 * 25.4);
  const mass = brepMassProperties(imported, 1);
  assert.ok(
    Math.abs(mass.volume - expectedVol) / expectedVol < 1e-5,
    `expected INCH cylinder volume ${expectedVol}, got ${mass.volume}`,
  );
});

test('#4613: importStep supports chained CONVERSION_BASED_UNIT (FOOT -> 12 INCH -> mm)', () => {
  const box = createBoxBrep(1, 1, 1);
  const baseStep = exportStep(box, { schema: 'AP242' });
  const m = baseStep.match(MILLI_UNIT_RE);
  assert.ok(m);
  const id = m[1];
  const footStep = baseStep.replace(
    MILLI_UNIT_RE,
    `#${id}=(CONVERSION_BASED_UNIT('FOOT',#9994)LENGTH_UNIT()NAMED_UNIT(#9998));\n`
    + `#9994=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(12.0),#9995);\n`
    + `#9995=(CONVERSION_BASED_UNIT('INCH',#9997)LENGTH_UNIT()NAMED_UNIT(#9998));\n`
    + `#9997=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#9999);\n`
    + `#9998=DIMENSIONAL_EXPONENTS(1.0,0.0,0.0,0.0,0.0,0.0,0.0);\n`
    + `#9999=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));`,
  );
  const imported = importStep(footStep);
  const chk = checkBrep(imported, { strict: true });
  assert.equal(chk.valid, true, JSON.stringify(chk.issues));
  const expectedVol = 304.8 ** 3;
  const mass = brepMassProperties(imported, 1);
  assert.ok(
    Math.abs(mass.volume - expectedVol) / expectedVol < 1e-6,
    `expected FOOT cube volume ${expectedVol}, got ${mass.volume}`,
  );
});

test('#4613: importStep refuses unsupported or non-positive LENGTH_UNIT declarations with BrepError(INPUT)', () => {
  const box = createBoxBrep(2, 3, 4);
  const baseStep = exportStep(box, { schema: 'AP242' });
  const m = baseStep.match(MILLI_UNIT_RE);
  assert.ok(m);
  const id = m[1];

  const badPrefixStep = withSiPrefix(baseStep, '.MEGA.');
  assert.throws(
    () => importStep(badPrefixStep),
    err => err instanceof BrepError && err.code === 'INPUT',
  );

  const nonPositiveFactorStep = baseStep.replace(
    MILLI_UNIT_RE,
    `#${id}=(CONVERSION_BASED_UNIT('BAD',#9997)LENGTH_UNIT()NAMED_UNIT(#9998));\n`
    + `#9997=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(-25.4),#9999);\n`
    + `#9998=DIMENSIONAL_EXPONENTS(1.0,0.0,0.0,0.0,0.0,0.0,0.0);\n`
    + `#9999=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));`,
  );
  assert.throws(
    () => importStep(nonPositiveFactorStep),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
});

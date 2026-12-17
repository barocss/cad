import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanAnalytic, checkBrep, evaluateCadPart, outputOf } from '../dist/index.js';
import { part, sketch } from '../dist/api/index.js';
import { documentOf } from '../scripts/rb/fuzz-gen.mjs';

function makeCylinderBrep(r, h, x = 0, y = 0) {
  const doc = part().extrude(sketch().circle({ r, x, y }), { h }).doc;
  return evaluateCadPart(doc).outputs[0].brep;
}

function makeSphereBrep(r, move = [0, 0, 0]) {
  const { document, root } = documentOf({
    leaf: { kind: 'sphere', r, rot: [], move },
  });
  return outputOf(evaluateCadPart(document), root).brep;
}

test('internally tangent parallel cylinder subtract is refused at every angle (rotational invariance)', () => {
  const R = 10;
  const r = 5;
  const h = 20;
  const dist = R - r;
  const angles = [0, 30, 45, 90, 135, 180, 270];

  for (const deg of angles) {
    const rad = (deg * Math.PI) / 180;
    const dx = dist * Math.cos(rad);
    const dy = dist * Math.sin(rad);

    assert.throws(
      () =>
        part()
          .extrude(sketch().circle({ r: R, x: 0, y: 0 }), { h })
          .subtract((q) => q.extrude(sketch().circle({ r, x: dx, y: dy }), { h })),
      (err) => err && (err.code === 'GEOMETRY' || err.code === 'TOPOLOGY'),
      `part().subtract() must refuse internally tangent cylinders at ${deg} deg`,
    );

    const aBrep = makeCylinderBrep(R, h, 0, 0);
    const bBrep = makeCylinderBrep(r, h, dx, dy);
    assert.throws(
      () => booleanAnalytic(aBrep, bBrep, 'difference'),
      (err) => err && (err.code === 'GEOMETRY' || err.code === 'TOPOLOGY'),
      `booleanAnalytic difference must refuse internally tangent cylinders at ${deg} deg`,
    );
  }
});

test('internally tangent sphere subtract is refused in every offset direction (SO(3) invariance)', () => {
  const outer = makeSphereBrep(10, [0, 0, 0]);
  const offsets = [
    ['dx', [5, 0, 0]],
    ['-dx', [-5, 0, 0]],
    ['dy', [0, 5, 0]],
    ['dz', [0, 0, 5]],
    ['diag', [5 / Math.sqrt(3), 5 / Math.sqrt(3), 5 / Math.sqrt(3)]],
  ];

  for (const [label, move] of offsets) {
    const inner = makeSphereBrep(5, move);
    assert.throws(
      () => booleanAnalytic(outer, inner, 'difference'),
      (err) => err && (err.code === 'GEOMETRY' || err.code === 'TOPOLOGY'),
      `booleanAnalytic difference must refuse internally tangent spheres along ${label}`,
    );
  }
});

test('near-tangent controls and valid union/intersection still pass strict B-rep checks', () => {
  for (const deg of [0, 90]) {
    const rad = (deg * Math.PI) / 180;
    const dx = 4.999 * Math.cos(rad);
    const dy = 4.999 * Math.sin(rad);
    const doc = part()
      .extrude(sketch().circle({ r: 10, x: 0, y: 0 }), { h: 20 })
      .subtract((q) => q.extrude(sketch().circle({ r: 5, x: dx, y: dy }), { h: 20 }))
      .doc;
    const brep = evaluateCadPart(doc).outputs[0].brep;
    const report = checkBrep(brep, { strict: true });
    assert.equal(report.valid, true, `near-tangent cylinder (${deg} deg) should pass strict check: ${report.issues.join('; ')}`);
  }

  const spOuter = makeSphereBrep(10, [0, 0, 0]);
  const spNear = makeSphereBrep(5, [4.999, 0, 0]);
  const spDiff = booleanAnalytic(spOuter, spNear, 'difference');
  const spDiffReport = checkBrep(spDiff, { strict: true });
  assert.equal(spDiffReport.valid, true, `near-tangent sphere diff should pass strict check: ${spDiffReport.issues.join('; ')}`);

  // Internally tangent union & intersection remain valid manifold solids.
  const cylOuter = makeCylinderBrep(10, 20, 0, 0);
  const cylInner90 = makeCylinderBrep(5, 20, 0, 5);
  assert.equal(checkBrep(booleanAnalytic(cylOuter, cylInner90, 'union'), { strict: true }).valid, true);
  assert.equal(checkBrep(booleanAnalytic(cylOuter, cylInner90, 'intersection'), { strict: true }).valid, true);

  const spInnerDx = makeSphereBrep(5, [5, 0, 0]);
  assert.equal(checkBrep(booleanAnalytic(spOuter, spInnerDx, 'union'), { strict: true }).valid, true);
  assert.equal(checkBrep(booleanAnalytic(spOuter, spInnerDx, 'intersection'), { strict: true }).valid, true);
});

test('checkBrep({ strict: true }) rejects pinched closed-solid loops and non-adjacent tangent curved faces', () => {
  const cylOuter = makeCylinderBrep(10, 20, 0, 0);
  const cylInner90 = makeCylinderBrep(5, 20, 0, 5);
  const keptCyl = booleanAnalytic(cylOuter, cylInner90, 'difference', { nonManifold: 'keep' });
  const strictCyl = checkBrep(keptCyl, { strict: true });
  assert.equal(strictCyl.valid, false, 'strict checkBrep must reject 90 deg tangent cylinder subtract B-rep');
  assert.equal(
    strictCyl.issues.some((m) => m.includes('pinches at vertex') || m.includes('tangent cylindrical faces')),
    true,
    `expected pinch or tangent cylinder issue, got: ${strictCyl.issues.join('; ')}`,
  );

  const spOuter = makeSphereBrep(10, [0, 0, 0]);
  const spInnerDx = makeSphereBrep(5, [5, 0, 0]);
  const keptSp = booleanAnalytic(spOuter, spInnerDx, 'difference', { nonManifold: 'keep' });
  const strictSp = checkBrep(keptSp, { strict: true });
  assert.equal(strictSp.valid, false, 'strict checkBrep must reject dx=5 tangent sphere subtract B-rep');
  assert.equal(
    strictSp.issues.some((m) => m.includes('tangent spherical faces')),
    true,
    `expected tangent sphere issue, got: ${strictSp.issues.join('; ')}`,
  );
});

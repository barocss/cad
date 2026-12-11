import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

const IDEAL_ORACLE_VOLUME = 24.150436334775904;

function makeHelicalCrossingDoc(order: 'ab' | 'ba', opts?: { phase?: number; helixAngle?: number }): StudioDoc {
  const helixAngle = opts?.helixAngle ?? 20;
  const phase = opts?.phase ?? 3;
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'gear',
    module: 2,
    helixAngle,
    hand: 'right',
    teeth: 18,
    faceWidth: 6,
    thicknessReduction: 0.05,
    center: [0, 0],
    generator: 'spur-gear@0',
  });
  doc = withNode(doc, {
    kind: 'gear',
    module: 2,
    helixAngle,
    hand: 'left',
    teeth: 18,
    faceWidth: 6,
    thicknessReduction: 0.05,
    center: [0, 0],
    mesh: { gear: 0, phase },
    generator: 'spur-gear@0',
  });
  doc = withNode(doc, {
    kind: 'intersect',
    left: { node: order === 'ab' ? 0 : 1, side: 'solid' },
    right: { node: order === 'ab' ? 1 : 0, side: 'solid' },
  });
  return doc;
}

test('#1668 Studio reopen: preserves input identity and achieves <= 1e-6 volume accuracy in both operand orders', async () => {
  for (const order of ['ab', 'ba'] as const) {
    const doc = makeHelicalCrossingDoc(order);
    const opened = await readStudioFile(encodeStudioFile(doc));
    assert.ok('doc' in opened, `reopen failed: ${JSON.stringify(opened)}`);
    assert.deepEqual(opened.doc.nodes, doc.nodes, 'reopened Studio file must preserve exact helical gear input identity');

    const evalRes = evaluateDoc(opened.doc, 1);
    assert.ok(evalRes.ok, evalRes.ok ? '' : evalRes.error.detail);
    const totalVolume = evalRes.bodies.reduce((sum, b) => sum + (b.volume ?? 0), 0);
    const relErr = Math.abs(totalVolume - IDEAL_ORACLE_VOLUME) / IDEAL_ORACLE_VOLUME;
    assert.ok(
      relErr <= 1e-6,
      `Studio reopen (${order}) relErr ${relErr.toExponential(3)} > 1e-6 (volume=${totalVolume})`,
    );
  }
});

test('#1668 Studio reopen: non-crossing (phase 0°) intersect yields empty overlap and out-of-range helix angle (50°) refuses cleanly', async () => {
  const clearDoc = makeHelicalCrossingDoc('ab', { phase: 0 });
  const openedClear = await readStudioFile(encodeStudioFile(clearDoc));
  assert.ok('doc' in openedClear, `reopen failed: ${JSON.stringify(openedClear)}`);
  const clearRes = evaluateDoc(openedClear.doc, 1);
  assert.ok(clearRes.ok, clearRes.ok ? '' : clearRes.error.detail);
  assert.equal(clearRes.bodies.length, 0, '0° clear meshing helical pair intersection must produce zero overlap bodies');

  const badAngleDoc = makeHelicalCrossingDoc('ab', { helixAngle: 50 });
  const openedBad = await readStudioFile(encodeStudioFile(badAngleDoc));
  assert.ok('doc' in openedBad, `reopen failed: ${JSON.stringify(openedBad)}`);
  const badRes = evaluateDoc(openedBad.doc, 1);
  assert.equal(badRes.ok, false, '50° helix angle must be refused on Studio evaluation');
  if (!badRes.ok) {
    assert.equal(badRes.error.code, 'UNSUPPORTED_GEAR_KIND');
    assert.match(badRes.error.detail, /helix angle 50°/);
  }
});

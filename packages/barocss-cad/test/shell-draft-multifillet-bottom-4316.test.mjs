import test from 'node:test';
import assert from 'node:assert/strict';
import { part, BarocssError } from '../dist/api/index.js';
import { brepMassProperties, checkBrep, evaluateCadPart, faceGeometry, outputOf, tessellateBrep, validateExportMesh } from '../dist/index.js';

test('#4316: draft(5 deg) + side fillet(3) + top fillet(2) + bottom open shell(1.5) builds watertight shell without false WALL_TOO_THIN', () => {
  const solid = part('repro_draft_shell')
    .box({ w: 60, d: 50, h: 25 })
    .draft((b) => b.faces().vertical(), { angle: 5, pull: 'z' })
    .fillet((b) => b.edges().not(b.edges().horizontal()), { radius: 3 })
    .fillet((b) => b.edges().onFace(b.faces().top()), { radius: 2 });
  const shelled = solid.shell((b) => b.faces().bottom(), { t: 1.5 });

  const out = outputOf(evaluateCadPart(shelled.doc), shelled.doc.features.at(-1).id);
  const report = checkBrep(out.brep, { strict: true });
  assert.equal(report.valid, true, JSON.stringify(report.issues));
  assert.equal(out.brep.bodies.length, 1);
  assert.equal(report.counts.shells, 1);

  const solidVol = solid.mass({ density: 1 }).volume;
  const shellVol = shelled.mass({ density: 1 }).volume;
  assert.ok(shellVol > 0 && shellVol < 0.3 * solidVol, `expected hollowed shell volume ${shellVol} << solid volume ${solidVol}`);

  const mesh = tessellateBrep(out.brep);
  const validation = validateExportMesh(mesh, { format: 'stl' });
  assert.equal(validation.ok, true, JSON.stringify(validation.issues));
});

test('#4316 negative control: genuinely thin drafted solid still refuses with PARAMETER/WALL_TOO_THIN', () => {
  const thin = part('thin_draft_neg')
    .box({ w: 20, d: 20, h: 2 })
    .draft((b) => b.faces().vertical(), { angle: 5, pull: 'z' });
  assert.throws(
    () => thin.shell((b) => b.faces().bottom(), { t: 2.5 }),
    (err) => err instanceof BarocssError && err.code === 'PARAMETER',
  );
  // A drafted solid with a non-adjacent thin top face (h = 1.4 mm at top after cut, t = 2.0 mm) must still fail thinCheck.
  const thinRoof = part('thin_draft_roof')
    .box({ w: 40, d: 40, h: 1.4 })
    .draft((b) => b.faces().vertical(), { angle: 5, pull: 'z' });
  assert.throws(
    () => thinRoof.shell((b) => b.faces().bottom(), { t: 2.0 }),
    (err) => err instanceof BarocssError && err.code === 'PARAMETER',
  );
});

test('#5287: box -> top 4-edge fillet R3 -> vertical chamfer 2 -> through-hole D8 -> open shell (1 mm & 2 mm)', () => {
  const sk1 = { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [32, 32] };
  const b1 = { id: 'b1', kind: 'extrude', sketch: 'sk1', height: 16 };
  const boxBrep = outputOf(evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [sk1, b1] }), 'b1').brep;
  const topEdges = boxBrep.edges
    .filter(e => Math.abs(e.curve.controlPoints[0][2] - 16) < 1e-4 && Math.abs(e.curve.controlPoints.at(-1)[2] - 16) < 1e-4)
    .map(e => e.name);
  const f1 = { id: 'f1', kind: 'fillet', target: 'b1', edges: topEdges, radius: 3 };
  const filBrep = outputOf(evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [sk1, b1, f1] }), 'f1').brep;
  const vertEdge = filBrep.edges.find(e => {
    const a = e.curve.controlPoints[0], b = e.curve.controlPoints.at(-1);
    return Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4 && Math.abs(a[2] - b[2]) > 5;
  });
  assert.ok(vertEdge, 'expected vertical sharp edge');
  const ch1 = { id: 'ch1', kind: 'chamfer', target: 'f1', edges: [vertEdge.name], distance: 2 };
  const h1 = { id: 'h1', kind: 'hole', target: 'ch1', face: 'b1.top', center: [16, 16], radius: 4 };
  const preShell = outputOf(evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [sk1, b1, f1, ch1, h1] }), 'h1').brep;
  const solidVol = brepMassProperties(preShell, 1).volume;

  const vols = [];
  for (const thickness of [1, 2]) {
    const shOut = outputOf(evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [sk1, b1, f1, ch1, h1, { id: 'sh1', kind: 'shell', target: 'h1', open: ['b1.top'], thickness }],
    }), 'sh1').brep;
    assert.equal(shOut.shells.length, 1, `expected open shell to have 1 shell, got ${shOut.shells.length}`);
    const report = checkBrep(shOut, { strict: true });
    assert.equal(report.valid, true, JSON.stringify(report.issues));
    const v = brepMassProperties(shOut, 1).volume;
    assert.ok(v > 0 && v < solidVol, `expected 0 < shellVol(${v}) < solidVol(${solidVol})`);
    vols.push(v);
  }
  assert.ok(vols[1] > vols[0], `expected thicker shell volume ${vols[1]} > ${vols[0]}`);
});

test('#5269: drafted (3 deg) arc-loop extrude -> hole -> split -> fillet R1.5 -> bottom-open shell (0.5, 1.2, 2.0 mm)', () => {
  const sk2 = {
    id: 'sk2',
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [40, 0] },
      { kind: 'arc', start: [40, 5], center: [40, 15], direction: 'ccw' },
      { kind: 'line', start: [40, 25] },
      { kind: 'line', start: [40, 30] },
      { kind: 'line', start: [0, 30] },
    ],
  };
  const ex2 = { id: 'ex2', kind: 'extrude', sketch: 'sk2', height: 20, draft: 3 };
  const h2 = { id: 'h2', kind: 'hole', target: 'ex2', face: 'ex2.top', center: [22, 15], radius: 5 };
  const sp2 = { id: 'sp2', kind: 'split', target: 'h2', normal: [0, 1, 0], at: 15 };
  const spSnap = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [sk2, ex2, h2, sp2] });
  const spBrep = spSnap.outputs.find(o => o.feature === 'sp2').brep;
  const topSharp = spBrep.edges
    .filter(e => Math.abs(e.curve.controlPoints[0][2] - 20) < 1e-3 && Math.abs(e.curve.controlPoints.at(-1)[2] - 20) < 1e-3)
    .map(e => e.name);
  const fil2 = { id: 'fil2', kind: 'fillet', target: 'sp2/0', edges: [topSharp[0]], radius: 1.5 };
  const filBrep = outputOf(evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [sk2, ex2, h2, sp2, fil2] }), 'fil2').brep;
  const solidVol = brepMassProperties(filBrep, 1).volume;
  const bottomFace = filBrep.faces.find(f => { const g = faceGeometry(f); return g.kind === 'plane' && g.n[2] < -0.9; });
  assert.ok(bottomFace, 'expected bottom planar face');

  const vols = [];
  for (const thickness of [0.5, 1.2, 2.0]) {
    const shBrep = outputOf(evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [sk2, ex2, h2, sp2, fil2, { id: 'sh2', kind: 'shell', target: 'fil2', open: [bottomFace.name], thickness }],
    }), 'sh2').brep;
    assert.equal(shBrep.shells.length, 1, `expected open shell to have 1 shell at t=${thickness}, got ${shBrep.shells.length}`);
    // The open rim must stay flush with the opened bottom (z = 0): before the fix the drafted wall slab's corner ear
    // dipped to z ~ -0.03..-0.07 at t = 0.5 / 1.2 and made a 3-use edge (SHELL_WALL_UNION).
    const zs = shBrep.vertices.map(vx => vx.point[2]);
    assert.ok(Math.min(...zs) > -1e-6, `open rim dips below z=0 at t=${thickness}: min z ${Math.min(...zs)}`);
    assert.ok(Math.max(...zs) < 20 + 1e-6, `shell exceeds solid top at t=${thickness}: max z ${Math.max(...zs)}`);
    const report = checkBrep(shBrep, { strict: true });
    assert.equal(report.valid, true, JSON.stringify(report.issues));
    const v = brepMassProperties(shBrep, 1).volume;
    assert.ok(v > 0 && v < solidVol, `expected 0 < shellVol(${v}) < solidVol(${solidVol})`);
    vols.push(v);
  }
  assert.ok(vols[2] > vols[1] && vols[1] > vols[0], `expected strictly increasing shell volumes: ${vols.join(' < ')}`);
  assert.throws(
    () => evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [sk2, ex2, h2, sp2, fil2, { id: 'sh2_over', kind: 'shell', target: 'fil2', open: [bottomFace.name], thickness: 8 }],
    }),
    /leaves no hollow/,
  );
});

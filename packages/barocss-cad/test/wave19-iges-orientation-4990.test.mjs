import test from 'node:test';
import assert from 'node:assert/strict';
import {
  importGeneralIGESAsBrep,
  checkBrep,
  brepMassProperties,
} from '../dist/index.js';

function pad8(n) {
  return String(n).padStart(8, ' ');
}

function buildIgesFile({ unitFlag = 2, product = 'ORIENT_TEST', entities }) {
  const lines = [];
  const rec = (body, sec, seq) => body.padEnd(72, ' ') + sec + String(seq).padStart(7, ' ');

  lines.push(rec('IGES 5.3 Shell Orientation Regression Test (#4990)', 'S', 1));

  const gText = `1H,,1H;,${product.length}H${product},10Hsample.igs,9HBaroCSS,4H2026,32,38,6,308,15,${product.length}H${product},1.0,${unitFlag},2HMM,1,0.001,15H20261221.000000,0.0001,1000.0,6HAuthor,3HOrg,11,0,15H20261221.000000;`;
  const gLines = [];
  for (let i = 0; i < gText.length; i += 72) {
    gLines.push(rec(gText.slice(i, i + 72), 'G', gLines.length + 1));
  }
  lines.push(...gLines);

  const dLines = [];
  const pLines = [];
  let pSeq = 1;

  for (let idx = 0; idx < entities.length; idx++) {
    const e = entities[idx];
    const dePtr = idx * 2 + 1;
    const pStart = pSeq;
    const paramStr = `${e.type},${e.params.join(',')};`;
    const chunks = [];
    for (let c = 0; c < paramStr.length; c += 64) {
      chunks.push(paramStr.slice(c, c + 64));
    }
    for (const chunk of chunks) {
      pLines.push(chunk.padEnd(64, ' ') + pad8(dePtr) + 'P' + String(pSeq).padStart(7, ' '));
      pSeq++;
    }
    const status = String(e.status ?? '00000000').padStart(8, '0');
    const transform = e.transform ?? 0;
    const form = e.form ?? 0;
    const label = String(e.label ?? '').slice(0, 8).padStart(8, ' ');
    const d1 = pad8(e.type) + pad8(pStart) + pad8(0) + pad8(0) + pad8(0) + pad8(0) + pad8(transform) + pad8(0) + status;
    const d2 = pad8(e.type) + pad8(0) + pad8(0) + pad8(chunks.length) + pad8(form) + pad8(0) + pad8(0) + label + pad8(0);
    dLines.push(rec(d1, 'D', dePtr));
    dLines.push(rec(d2, 'D', dePtr + 1));
  }

  lines.push(...dLines, ...pLines);
  const tBody = `S${String(1).padStart(7, '0')}G${String(gLines.length).padStart(7, '0')}D${String(dLines.length).padStart(7, '0')}P${String(pLines.length).padStart(7, '0')}`;
  lines.push(rec(tBody, 'T', 1));
  return lines.join('\n') + '\n';
}

function makeBilinearPatch128(p00, p10, p01, p11, label, invert = false) {
  const a10 = invert ? p01 : p10;
  const a01 = invert ? p10 : p01;
  return {
    type: 128,
    label,
    params: [
      1, 1, 1, 1, 0, 0, 1, 0, 0,
      0, 0, 1, 1,
      0, 0, 1, 1,
      1, 1, 1, 1,
      ...p00, ...a10, ...a01, ...p11,
      0, 1, 0, 1,
    ],
  };
}

/** Build a 10x10x10 mm cube from 6 Type 128 bilinear patches, flipping faces where `invertMask[i]` is true. */
function buildCubeIges(invertMask) {
  const L = 10;
  // Each quad is defined with outward UV normal (p10 - p00) x (p01 - p00).
  const faces = [
    { label: 'BOTTOM', pts: [[0, 0, 0], [0, L, 0], [L, 0, 0], [L, L, 0]] }, // -Z
    { label: 'TOP',    pts: [[0, 0, L], [L, 0, L], [0, L, L], [L, L, L]] }, // +Z
    { label: 'FRONT',  pts: [[0, 0, 0], [L, 0, 0], [0, 0, L], [L, 0, L]] }, // -Y
    { label: 'BACK',   pts: [[0, L, 0], [0, L, L], [L, L, 0], [L, L, L]] }, // +Y
    { label: 'LEFT',   pts: [[0, 0, 0], [0, 0, L], [0, L, 0], [0, L, L]] }, // -X
    { label: 'RIGHT',  pts: [[L, 0, 0], [L, L, 0], [L, 0, L], [L, L, L]] }, // +X
  ];
  const entities = faces.map((f, i) =>
    makeBilinearPatch128(f.pts[0], f.pts[1], f.pts[2], f.pts[3], f.label, Boolean(invertMask[i])),
  );
  return buildIgesFile({ entities });
}

test('#4990 Case 1: Mixed-UV 10x10x10 cube (1 inward + 5 outward faces) yields valid positive-volume solid', () => {
  const iges = buildCubeIges([true, false, false, false, false, false]);
  const res = importGeneralIGESAsBrep(iges, { idPrefix: 'mixed1' });

  assert.equal(res.valid, true, `import result issues: ${res.issues.join('; ')}`);
  assert.equal(res.brep.bodies[0].kind, 'solid');
  assert.equal(res.brep.shells[0].closed, true);

  const strict = checkBrep(res.brep, { strict: true });
  assert.equal(strict.valid, true, `strict checkBrep issues: ${strict.issues.join('; ')}`);

  const mass = brepMassProperties(res.brep, 1);
  assert.ok(
    Math.abs(mass.volume - 1000) < 1e-3,
    `expected volume 1000 mm³, got ${mass.volume}`,
  );
});

test('#4990 Case 2: All-inward-UV 10x10x10 cube (all 6 faces inward) flips to valid positive-volume solid', () => {
  const iges = buildCubeIges([true, true, true, true, true, true]);
  const res = importGeneralIGESAsBrep(iges, { idPrefix: 'inward6' });

  assert.equal(res.valid, true, `import result issues: ${res.issues.join('; ')}`);
  assert.equal(res.brep.bodies[0].kind, 'solid');
  assert.equal(res.brep.shells[0].closed, true);

  const strict = checkBrep(res.brep, { strict: true });
  assert.equal(strict.valid, true, `strict checkBrep issues: ${strict.issues.join('; ')}`);

  const mass = brepMassProperties(res.brep, 1);
  assert.ok(
    Math.abs(mass.volume - 1000) < 1e-3,
    `expected volume 1000 mm³, got ${mass.volume}`,
  );
});

test('#4990 Case 3: Checkerboard 10x10x10 cube (3 inward + 3 outward faces) yields valid positive-volume solid', () => {
  const iges = buildCubeIges([true, false, true, false, true, false]);
  const res = importGeneralIGESAsBrep(iges, { idPrefix: 'checker3' });

  assert.equal(res.valid, true, `import result issues: ${res.issues.join('; ')}`);
  assert.equal(res.brep.bodies[0].kind, 'solid');
  assert.equal(res.brep.shells[0].closed, true);

  const strict = checkBrep(res.brep, { strict: true });
  assert.equal(strict.valid, true, `strict checkBrep issues: ${strict.issues.join('; ')}`);

  const mass = brepMassProperties(res.brep, 1);
  assert.ok(
    Math.abs(mass.volume - 1000) < 1e-3,
    `expected volume 1000 mm³, got ${mass.volume}`,
  );
});

test('#4990 Case 4: Open 2-face mixed-UV sheet stays open sheet with Möbius-consistent shared edge', () => {
  const L = 10;
  const iges = buildIgesFile({
    entities: [
      makeBilinearPatch128([0, 0, 0], [0, L, 0], [L, 0, 0], [L, L, 0], 'BASE', false),
      makeBilinearPatch128([0, 0, 0], [L, 0, 0], [0, 0, L], [L, 0, L], 'WALL', true),
    ],
  });
  const res = importGeneralIGESAsBrep(iges, { idPrefix: 'open2' });

  assert.equal(res.valid, true, `import result issues: ${res.issues.join('; ')}`);
  assert.equal(res.brep.bodies[0].kind, 'sheet');
  assert.equal(res.brep.shells[0].closed, false);

  const strict = checkBrep(res.brep, { strict: true });
  assert.equal(strict.valid, true, `strict checkBrep issues: ${strict.issues.join('; ')}`);

  // The shared edge must have mutual twin coedges with opposite senses.
  const twinCoedges = res.brep.coedges.filter(c => c.twin !== null);
  assert.equal(twinCoedges.length, 2);
  assert.notEqual(twinCoedges[0].sense, twinCoedges[1].sense);
});

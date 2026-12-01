import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  outputOf,
  massPropertiesOf,
  checkBrep,
  faceGeometry,
} from '../dist/index.js';
import { brepBounds } from '../dist/brep/brep-bounds.js';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });

function voxelCage(cells, scale = [20, 20, 20], deform = p => p) {
  const occupied = new Set(cells.map(c => c.join(',')));
  const vMap = new Map(), positions = [], faces = [];
  const vid = (x, y, z) => {
    const k = `${x},${y},${z}`;
    if (!vMap.has(k)) {
      vMap.set(k, positions.length / 3);
      positions.push(...deform([x * scale[0], y * scale[1], z * scale[2]]));
    }
    return vMap.get(k);
  };
  const dirs = [
    [[1, 0, 0], [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]]],
    [[-1, 0, 0], [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]]],
    [[0, 1, 0], [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]]],
    [[0, -1, 0], [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]],
    [[0, 0, 1], [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]],
    [[0, 0, -1], [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]]],
  ];
  for (const [cx, cy, cz] of cells) {
    for (const [[dx, dy, dz], corners] of dirs) {
      if (!occupied.has(`${cx + dx},${cy + dy},${cz + dz}`)) {
        faces.push(corners.map(([ox, oy, oz]) => vid(cx + ox, cy + oy, cz + oz)));
      }
    }
  }
  return { positions, faces };
}

function genus2YokeCage() {
  const cells = [];
  for (let x = 0; x < 7; x++) for (let y = 0; y < 3; y++) {
    if (y === 1 && (x === 2 || x === 4)) continue;
    cells.push([x, y, 0]);
  }
  return voxelCage(cells, [20, 20, 20], ([x, y, z]) => {
    const cx = x - 70, cy = y - 30;
    const arch = 15 * Math.cos((cx / 70) * (Math.PI / 2));
    const bow = 10 * Math.cos((cx / 70) * (Math.PI / 2)) * (cy >= 0 ? 1 : -1);
    return [x, y + bow, z + arch];
  });
}

function torusCage(n, m, R = 24, r = 9) {
  const positions = [], faces = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    const u = 2 * Math.PI * i / n, v = 2 * Math.PI * j / m;
    positions.push((R + r * Math.cos(v)) * Math.cos(u), (R + r * Math.cos(v)) * Math.sin(u), r * Math.sin(v));
  }
  const at = (i, j) => (i % n) * m + (j % m);
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    faces.push([at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
  }
  return { positions, faces };
}

function subdCubeCage(size = 30) {
  const s = size;
  return {
    positions: [
      0, 0, 0, s, 0, 0, s, s, 0, 0, s, 0,
      0, 0, s, s, 0, s, s, s, s, 0, s, s,
    ],
    faces: [
      [0, 3, 2, 1], [4, 5, 6, 7],
      [0, 1, 5, 4], [1, 2, 6, 5],
      [2, 3, 7, 6], [3, 0, 4, 7],
    ],
  };
}

/** Verify every face created by the split box lies strictly on the intended cut plane (0.00 mm side clipping). */
function assertNoSideClipping(brep, splitId, axisIndex, cutAt, label) {
  const cutFaces = brep.faces.filter(f => (f.name ?? '').startsWith(`${splitId}.cut`));
  assert.ok(cutFaces.length > 0, `${label}: expected at least one split cap face`);
  for (const face of cutFaces) {
    const g = faceGeometry(face);
    assert.equal(g.kind, 'plane', `${label}: split cap ${face.name} must be planar`);
    assert.ok(
      Math.abs(Math.abs(g.n[axisIndex]) - 1) < 1e-9,
      `${label}: unexpected non-split-plane cut scar ${face.name} with normal ${JSON.stringify(g.n)}`,
    );
    assert.ok(
      Math.abs(g.o[axisIndex] - cutAt) < 1e-7,
      `${label}: cut face ${face.name} plane offset ${g.o[axisIndex]} !== ${cutAt}`,
    );
  }
}

function assertAxisAlignedSplitsConserved(label, baseFeatures, targetId, cuts) {
  const baseRes = evaluateCadPart(doc(baseFeatures));
  const baseOut = outputOf(baseRes, targetId);
  const baseReport = checkBrep(baseOut.brep, { strict: true });
  assert.equal(baseReport.valid, true, `${label} base strict valid: ${baseReport.issues.join('; ')}`);
  const baseVol = massPropertiesOf(baseOut).volume;
  const baseBox = brepBounds(baseOut.brep);

  for (const [axis, at] of cuts) {
    const axisIndex = 'xyz'.indexOf(axis);
    const sp = evaluateCadPart(doc([
      ...baseFeatures,
      { id: 'sp', kind: 'split', target: targetId, axis, at },
    ]));
    assert.equal(sp.outputs.length, 2, `${label} split(${axis}=${at}) outputs`);
    const [lo, hi] = sp.outputs;
    for (const [tag, piece] of [['lo', lo], ['hi', hi]]) {
      const rep = checkBrep(piece.brep, { strict: true });
      assert.equal(rep.valid, true, `${label} split(${axis}=${at}) ${tag} strict valid: ${rep.issues.join('; ')}`);
      assertNoSideClipping(piece.brep, 'sp', axisIndex, at, `${label} split(${axis}=${at}) ${tag}`);
    }
    const vLo = massPropertiesOf(lo).volume;
    const vHi = massPropertiesOf(hi).volume;
    assert.ok(vLo > 0 && vHi > 0, `${label} split(${axis}=${at}) positive piece volumes`);
    const relErr = Math.abs((vLo + vHi) - baseVol) / baseVol;
    assert.ok(
      relErr <= 1e-9,
      `${label} split(${axis}=${at}) volume not conserved: sum=${vLo + vHi} base=${baseVol} relErr=${relErr}`,
    );
    const bLo = brepBounds(lo.brep);
    const bHi = brepBounds(hi.brep);
    for (let k = 0; k < 3; k++) {
      const unionMin = Math.min(bLo.min[k], bHi.min[k]);
      const unionMax = Math.max(bLo.max[k], bHi.max[k]);
      // Trimmed curved faces in brepBounds use 16-seg/quarter chord samples (<= 0.03 mm sag on R=20 sphere),
      // while assertNoSideClipping + volume <= 1e-9 already certify exact 0.00 mm protrusion preservation.
      assert.ok(
        Math.abs(unionMin - baseBox.min[k]) < 0.05 && Math.abs(unionMax - baseBox.max[k]) < 0.05,
        `${label} split(${axis}=${at}) axis ${k} bounds drift: [${unionMin}, ${unionMax}] vs [${baseBox.min[k]}, ${baseBox.max[k]}]`,
      );
    }
  }
}

test('Issue #1200: genus-2 arched SubD yoke axis-aligned split preserves interior bulges and volume <= 1e-9', () => {
  assertAxisAlignedSplitsConserved(
    'genus2-yoke',
    [{ id: 'yoke', kind: 'subd', cage: genus2YokeCage() }],
    'yoke',
    [['x', 70], ['y', 30], ['z', 18]],
  );
});

test('Issue #1200: SubD torus and SubD cube axis-aligned splits preserve volume <= 1e-9 and pass strict checkBrep', () => {
  assertAxisAlignedSplitsConserved(
    'subd-torus',
    [{ id: 'ring', kind: 'subd', cage: torusCage(16, 8, 24, 9) }],
    'ring',
    [['x', 0], ['y', 0], ['z', 0]],
  );
  assertAxisAlignedSplitsConserved(
    'subd-cube',
    [{ id: 'cube', kind: 'subd', cage: subdCubeCage(30) }],
    'cube',
    [['x', 15], ['y', 15], ['z', 15]],
  );
});

test('Issue #1200: general NURBS curved solids (revolved bulging barrel and revolved torus) axis-aligned splits conserve volume <= 1e-9', () => {
  // Revolved bulging barrel/vase (inner bore r=4, outer semicircular bulge r=10..25) tilted off-axis
  // so interior NURBS surface control points bulge far beyond its boundary edges.
  const barrelFeatures = [
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      segments: [
        { kind: 'line', start: [4, -15] },
        { kind: 'arc', start: [10, -15], center: [10, 0], direction: 'ccw' },
        { kind: 'line', start: [10, 15] },
        { kind: 'line', start: [4, 15] },
      ],
    },
    { id: 'rev', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    { id: 'rot1', kind: 'rotate', target: 'rev', axis: 'x', angle: 31 },
    { id: 'vase', kind: 'rotate', target: 'rot1', axis: 'y', angle: 23 },
  ];
  assertAxisAlignedSplitsConserved(
    'nurbs-bulging-barrel',
    barrelFeatures,
    'vase',
    [['x', 0], ['y', 0], ['z', 0]],
  );

  // Revolved torus (R = 24, r = 8) tilted off-axis.
  const torusFeatures = [
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [24, 0], radius: 8 },
    { id: 'rev', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    { id: 'rot1', kind: 'rotate', target: 'rev', axis: 'x', angle: 33 },
    { id: 'torus', kind: 'rotate', target: 'rot1', axis: 'z', angle: 25 },
  ];
  assertAxisAlignedSplitsConserved(
    'nurbs-rotated-torus',
    torusFeatures,
    'torus',
    [['x', 0], ['y', 0], ['z', 0]],
  );
});

test('Issue #1200: chained split and through-hole on bulging SubD solid stay strict-valid and well-bounded', () => {
  const yoke = genus2YokeCage();
  const baseVol = massPropertiesOf(outputOf(evaluateCadPart(doc([{ id: 'y', kind: 'subd', cage: yoke }])), 'y')).volume;

  // Chained split: first along Z, then split the lower half along X.
  const chained = evaluateCadPart(doc([
    { id: 'y', kind: 'subd', cage: yoke },
    { id: 'sz', kind: 'split', target: 'y', axis: 'z', at: 18 },
    { id: 'sx', kind: 'split', target: 'sz/0', axis: 'x', at: 70 },
  ]));
  assert.equal(chained.outputs.length, 3);
  for (const out of chained.outputs) {
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true, out.id);
  }
  const chainedSum = chained.outputs.reduce((acc, o) => acc + massPropertiesOf(o).volume, 0);
  assert.ok(Math.abs(chainedSum - baseVol) / baseVol <= 1e-9, `chained relErr=${Math.abs(chainedSum - baseVol) / baseVol}`);

  // Through-hole drilled through the bulging apex of the arched yoke must pierce completely through.
  const drilled = evaluateCadPart(doc([
    { id: 'y', kind: 'subd', cage: yoke },
    { id: 'h', kind: 'hole', target: 'y', axis: 'z', center: [70, 30], radius: 3 },
  ]));
  const holed = outputOf(drilled, 'h');
  const holeReport = checkBrep(holed.brep, { strict: true });
  assert.equal(holeReport.valid, true, holeReport.issues.join('; '));
  assert.equal(holeReport.topology[0].genus, 3, 'through-hole increases genus-2 yoke to genus 3');

  // Non-crossing split outside the actual solid must still refuse cleanly with SELECTION.
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'y', kind: 'subd', cage: yoke },
      { id: 'bad', kind: 'split', target: 'y', axis: 'z', at: 100 },
    ])),
    e => e.code === 'SELECTION',
  );
});

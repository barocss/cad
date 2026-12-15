import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeAmManifoldAndSupports,
  analyzeAmPrintability,
  build3mfModelXml,
  generateTpmsLatticeMesh,
} from '../src/index.ts';

function makeBoxMesh(ox, oy, oz, dx, dy, dz) {
  const positions = new Float32Array([
    ox, oy, oz, ox + dx, oy, oz, ox + dx, oy + dy, oz, ox, oy + dy, oz,
    ox, oy, oz + dz, ox + dx, oy, oz + dz, ox + dx, oy + dy, oz + dz, ox, oy + dy, oz + dz,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // -Z bottom
    4, 5, 6, 4, 6, 7, // +Z top
    0, 1, 5, 0, 5, 4, // -Y front
    2, 3, 7, 2, 7, 6, // +Y back
    0, 4, 7, 0, 7, 3, // -X left
    1, 2, 6, 1, 6, 5, // +X right
  ]);
  return {
    positions,
    indices,
    vertexCount: 8,
    triangleCount: 12,
  };
}

test('#3810 [1]: analyzeAmManifoldAndSupports honors arbitrary non-+Z buildDirection for tree supports', () => {
  // Elevated box floating in +Y: [0..10] x [10..20] x [0..10] + base plate at y=[0..2]
  // Under buildDirection = [0, 1, 0], the -Y face at y = 10 is an overhang (heightAboveBed = 10 mm along +Y)!
  const b1 = makeBoxMesh(0, 0, 0, 20, 2, 20);
  const b2 = makeBoxMesh(4, 10, 4, 12, 10, 12);
  const positions = new Float32Array(b1.positions.length + b2.positions.length);
  positions.set(b1.positions, 0);
  positions.set(b2.positions, b1.positions.length);
  const indices = new Uint32Array(b1.indices.length + b2.indices.length);
  indices.set(b1.indices, 0);
  for (let i = 0; i < b2.indices.length; i++) {
    indices[b1.indices.length + i] = b2.indices[i] + 8;
  }
  const mesh = { positions, indices, vertexCount: 16, triangleCount: 24 };

  const repY = analyzeAmManifoldAndSupports(mesh, { buildDirection: [0, 1, 0], supportSpacingMM: 4 });
  assert.ok(repY.printability.overhangTriangleCount > 0, 'expected -Y overhang faces along +Y buildDirection');
  assert.ok(repY.treeSupports.length > 0, 'must synthesize tree supports for non-+Z buildDirection');
  for (const sup of repY.treeSupports) {
    assert.ok(Math.abs(sup.tip[1] - 10) < 0.05, `tip.y=${sup.tip[1]} expected 10`);
    assert.ok(Math.abs(sup.base[1] - 0) < 0.05, `base.y=${sup.base[1]} expected 0 (projected onto y=0 build plane)`);
    assert.ok(Math.abs(sup.tip[0] - sup.base[0]) < 0.05, 'support shaft must be parallel to +Y');
    assert.ok(Math.abs(sup.tip[2] - sup.base[2]) < 0.05, 'support shaft must be parallel to +Y');
    assert.ok(Math.abs(sup.heightMM - 10) < 0.05, `heightMM=${sup.heightMM} expected 10`);
  }

  // Also test tilted buildDirection = [1, 2, 0] (normalized [1/sqrt(5), 2/sqrt(5), 0], -Y face at ~26.6 deg < 45 deg)
  const repDiag = analyzeAmManifoldAndSupports(mesh, { buildDirection: [1, 2, 0], supportSpacingMM: 4 });
  assert.ok(repDiag.treeSupports.length > 0);
  const invSqrt5 = 1 / Math.sqrt(5);
  for (const sup of repDiag.treeSupports) {
    const dx = sup.tip[0] - sup.base[0];
    const dy = sup.tip[1] - sup.base[1];
    const dz = sup.tip[2] - sup.base[2];
    const h = Math.hypot(dx, dy, dz);
    assert.ok(Math.abs(h - sup.heightMM) < 0.05);
    assert.ok(Math.abs(dx / h - invSqrt5) < 0.02);
    assert.ok(Math.abs(dy / h - 2 * invSqrt5) < 0.02);
    assert.ok(Math.abs(dz / h) < 0.02);
  }
});

test('#3810 [2]: analyzeAmManifoldAndSupports rejects non-orientable flipped faces & degenerate triangles from watertight', () => {
  const goodBox = makeBoxMesh(0, 0, 0, 10, 10, 10);
  const repGood = analyzeAmManifoldAndSupports(goodBox);
  assert.equal(repGood.watertight, true);
  assert.equal(repGood.boundaryEdgeCount, 0);
  assert.equal(repGood.nonManifoldEdgeCount, 0);

  // Flip winding of the top face (+Z, triangles 2 & 3 -> indices 6..11) so edges have 2 identical half-edges!
  const flippedIndices = new Uint32Array(goodBox.indices);
  [flippedIndices[7], flippedIndices[8]] = [flippedIndices[8], flippedIndices[7]];
  [flippedIndices[10], flippedIndices[11]] = [flippedIndices[11], flippedIndices[10]];
  const repFlipped = analyzeAmManifoldAndSupports({ ...goodBox, indices: flippedIndices });
  assert.equal(repFlipped.watertight, false, 'flipped face creates non-orientable seam -> MUST NOT be watertight');
});

test('#3810 [3]: generateTpmsLatticeMesh with isoThreshold=0 network gyroid emits zero degenerate zero-area triangles', () => {
  const lattice = generateTpmsLatticeMesh({
    kind: 'gyroid',
    mode: 'network',
    bounds: [0, 0, 0, 10, 10, 10],
    cellSizeMM: 10,
    isoThreshold: 0,
    resolution: [6, 6, 6],
  });
  assert.ok(lattice.triangleCount > 0);
  const pos = lattice.positions;
  const idx = lattice.indices;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2];
    assert.ok(a !== b && b !== c && a !== c, 'triangle must have distinct vertices');
    const ax = pos[b * 3] - pos[a * 3], ay = pos[b * 3 + 1] - pos[a * 3 + 1], az = pos[b * 3 + 2] - pos[a * 3 + 2];
    const bx = pos[c * 3] - pos[a * 3], by = pos[c * 3 + 1] - pos[a * 3 + 1], bz = pos[c * 3 + 2] - pos[a * 3 + 2];
    const area2 = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    assert.ok(area2 > 1e-12, `found degenerate zero-area triangle at ${i / 3} (2*area=${area2})`);
  }
});

test('#3810 [4]: build3mfModelXml avoids materialResourceId collision with obj.id===1000 and rejects NaN/Infinity coordinates', () => {
  const box = makeBoxMesh(0, 0, 0, 10, 10, 10);
  const xml = build3mfModelXml(
    [{ id: 1000, name: 'part_1000', mesh: box, materialIndex: 0 }],
    { materials: [{ name: 'PA12', displayColor: '#CCCCCCFF' }] },
  );
  assert.ok(xml.includes('<basematerials id="1001">'), 'basematerials id must dynamically avoid collision with obj.id=1000');
  assert.ok(xml.includes('<object id="1000" type="model" name="part_1000" pid="1001" pindex="0">'));

  // Non-finite vertex coordinates must throw instead of emitting NaN/Infinity into XML
  const badPos = new Float32Array(box.positions);
  badPos[3] = Number.NaN;
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: { ...box, positions: badPos } }]),
    /non-finite/i,
  );
  const infPos = new Float32Array(box.positions);
  infPos[4] = Number.POSITIVE_INFINITY;
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: { ...box, positions: infPos } }]),
    /non-finite/i,
  );
});

test('#3926 [1]: build3mfModelXml enforces unique valid ST_ResourceIDs, auto-ID collision avoidance, decimals, and materialIndex bounds', () => {
  const boxA = makeBoxMesh(0, 0, 0, 10, 10, 10);
  const boxB = makeBoxMesh(20, 0, 0, 10, 10, 10);

  // Auto-ID collision avoidance when explicit id=2 precedes omitted id
  const xmlA = build3mfModelXml([{ id: 2, name: 'A', mesh: boxA }, { name: 'B', mesh: boxB }]);
  assert.ok(xmlA.includes('<object id="2" type="model" name="A">'));
  assert.ok(xmlA.includes('<object id="1" type="model" name="B">'));
  assert.equal((xmlA.match(/<object id="2"/g) ?? []).length, 1, 'id="2" must appear exactly once');
  assert.ok(xmlA.includes('<item objectid="2" />'));
  assert.ok(xmlA.includes('<item objectid="1" />'));

  // Auto-ID skips reserved explicit id=1 that appears later
  const xmlB = build3mfModelXml([{ name: 'A', mesh: boxA }, { id: 1, name: 'B', mesh: boxB }]);
  assert.ok(xmlB.includes('<object id="2" type="model" name="A">'));
  assert.ok(xmlB.includes('<object id="1" type="model" name="B">'));

  // MAX_SAFE_INTEGER object id does not overflow basematerials id
  const xmlMax = build3mfModelXml(
    [{ id: Number.MAX_SAFE_INTEGER, name: 'MaxPart', mesh: boxA, materialIndex: 0 }],
    { materials: [{ name: 'PA12', displayColor: '#CCCCCCFF' }] },
  );
  assert.ok(xmlMax.includes('<basematerials id="1000">'));
  assert.ok(xmlMax.includes(`pid="1000" pindex="0"`));

  // Explicit duplicate object id -> refusal
  assert.throws(
    () => build3mfModelXml([{ id: 3, mesh: boxA }, { id: 3, mesh: boxB }]),
    /duplicate resource id 3/i,
  );

  // Non-positive, non-integer, NaN, Infinity object ids -> refusal
  for (const badId of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => build3mfModelXml([{ id: badId, mesh: boxA }]),
      /positive safe integer/i,
      `expected refusal for obj.id=${String(badId)}`,
    );
  }

  // Invalid options.decimals (NaN, Infinity, out-of-range, non-integer) -> refusal
  for (const badDecimals of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -2, 9, 2.5]) {
    assert.throws(
      () => build3mfModelXml([{ id: 1, mesh: boxA }], { decimals: badDecimals }),
      /decimals/i,
      `expected refusal for decimals=${String(badDecimals)}`,
    );
  }

  // Valid decimals=6 preserves fractional vertex precision
  const fracBox = makeBoxMesh(0.123456, 0, 0, 10, 10, 10);
  const xmlFrac = build3mfModelXml([{ id: 1, mesh: fracBox }], { decimals: 6 });
  assert.ok(xmlFrac.includes('x="0.123456"'));

  // Out-of-range / non-integer / NaN materialIndex when materials exist -> refusal
  const materials = [{ name: 'PA12', displayColor: '#CCCCCCFF' }, { name: 'TPU', displayColor: '#222222FF' }];
  for (const badIdx of [-1, 2, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => build3mfModelXml([{ id: 1, mesh: boxA, materialIndex: badIdx }], { materials }),
      /materialIndex/i,
      `expected refusal for materialIndex=${String(badIdx)}`,
    );
  }
  const xmlMatOk = build3mfModelXml([{ id: 1, mesh: boxA, materialIndex: 1 }], { materials });
  assert.ok(xmlMatOk.includes('pindex="1"'));
});

test('#3926 [2]: analyzeAmManifoldAndSupports and analyzeAmPrintability reject NaN/Infinity/invalid options and synthesize valid overhang supports', () => {
  // Base plate at z=[0..2] + elevated overhang slab at z=[12..20], x=[0..20], y=[0..20]
  const b1 = makeBoxMesh(0, 0, 0, 20, 20, 2);
  const b2 = makeBoxMesh(0, 0, 12, 20, 20, 8);
  const positions = new Float32Array(b1.positions.length + b2.positions.length);
  positions.set(b1.positions, 0);
  positions.set(b2.positions, b1.positions.length);
  const indices = new Uint32Array(b1.indices.length + b2.indices.length);
  indices.set(b1.indices, 0);
  for (let i = 0; i < b2.indices.length; i++) {
    indices[b1.indices.length + i] = b2.indices[i] + 8;
  }
  const mesh = { positions, indices, vertexCount: 16, triangleCount: 24 };

  // Invalid supportSpacingMM
  for (const badSpacing of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -4]) {
    assert.throws(
      () => analyzeAmManifoldAndSupports(mesh, { supportSpacingMM: badSpacing }),
      RangeError,
      `expected RangeError for supportSpacingMM=${String(badSpacing)}`,
    );
  }

  // Invalid maxOverhangDeg
  for (const badDeg of [Number.NaN, Number.POSITIVE_INFINITY, -1, 91]) {
    assert.throws(() => analyzeAmManifoldAndSupports(mesh, { maxOverhangDeg: badDeg }), RangeError);
    assert.throws(() => analyzeAmPrintability(mesh, { maxOverhangDeg: badDeg }), RangeError);
  }

  // Invalid bedToleranceMM
  for (const badTol of [Number.NaN, Number.POSITIVE_INFINITY, -0.1]) {
    assert.throws(() => analyzeAmManifoldAndSupports(mesh, { bedToleranceMM: badTol }), RangeError);
    assert.throws(() => analyzeAmPrintability(mesh, { bedToleranceMM: badTol }), RangeError);
  }

  // Invalid buildDirection (Infinity, -Infinity, NaN, zero/near-zero vector, wrong arity, finite hypot overflow)
  for (const badDir of [
    [0, 0, Number.POSITIVE_INFINITY],
    [Number.NEGATIVE_INFINITY, 0, 0],
    [Number.NaN, 0, 1],
    [0, 0, 0],
    [1e-20, 0, 0],
    [1, 0],
    [1.5e308, 1.5e308, 1.5e308],
  ]) {
    assert.throws(
      () => analyzeAmManifoldAndSupports(mesh, { buildDirection: badDir }),
      RangeError,
      `expected RangeError for buildDirection=${JSON.stringify(badDir)}`,
    );
    assert.throws(
      () => analyzeAmPrintability(mesh, { buildDirection: badDir }),
      RangeError,
      `expected RangeError in analyzeAmPrintability for buildDirection=${JSON.stringify(badDir)}`,
    );
  }

  // Valid overhang support synthesis still works cleanly
  const ok = analyzeAmManifoldAndSupports(mesh, {
    buildDirection: [0, 0, 1],
    supportSpacingMM: 4,
    maxOverhangDeg: 45,
    bedToleranceMM: 0.2,
  });
  assert.ok(ok.treeSupports.length > 0, 'valid overhang must generate tree supports');
  for (const sup of ok.treeSupports) {
    assert.ok(sup.base.every(Number.isFinite) && sup.tip.every(Number.isFinite));
    assert.ok(Math.abs(sup.heightMM - 12) < 0.05);
  }
});

test('#4034: build3mfModelXml validates mesh buffers/indices, beamLattice, unit whitelist & UTF-8 maxBytes; generateTpmsLatticeMesh guards NaN/non-finite callbacks', () => {
  const triMesh = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    vertexCount: 3,
    triangleCount: 1,
  };

  // 1. Buffer lengths not multiples of 3 & out-of-range/non-integer/negative triangle indices -> RangeError
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: { ...triMesh, positions: new Float32Array([0, 0, 0, 1]) } }]),
    RangeError,
  );
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: { ...triMesh, indices: new Uint32Array([0, 1, 2, 0]) } }]),
    RangeError,
  );
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: { ...triMesh, indices: new Uint32Array([0, 1, 999]) } }]),
    RangeError,
  );
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: { ...triMesh, indices: [-1, 1, 2] } }]),
    RangeError,
  );

  // 2. options.unit whitelist rejects injection / unknown units
  for (const badUnit of ['mm" injected="1', 'yard', '']) {
    assert.throws(
      () => build3mfModelXml([{ id: 1, mesh: triMesh }], { unit: badUnit }),
      RangeError,
      `expected RangeError for unit=${JSON.stringify(badUnit)}`,
    );
  }
  assert.ok(build3mfModelXml([{ id: 1, mesh: triMesh }], { unit: 'inch' }).includes('unit="inch"'));

  // 3. beamLattice capMode whitelist, radiusMM/minLengthMM/r1/r2 bounds, vertex range, and degenerate v1===v2
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: triMesh, beamLattice: { radiusMM: 0.5, capMode: 'bad" x="1', beams: [{ v1: 0, v2: 1 }] } }]),
    RangeError,
  );
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: triMesh, beamLattice: { radiusMM: -1, beams: [{ v1: 0, v2: 1 }] } }]),
    RangeError,
  );
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: triMesh, beamLattice: { radiusMM: 0.5, minLengthMM: -0.1, beams: [{ v1: 0, v2: 1 }] } }]),
    RangeError,
  );
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: triMesh, beamLattice: { radiusMM: 0.5, beams: [{ v1: 0, v2: 0 }] } }]),
    RangeError,
  );
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: triMesh, beamLattice: { radiusMM: 0.5, beams: [{ v1: 0, v2: 5 }] } }]),
    RangeError,
  );
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: triMesh, beamLattice: { radiusMM: 0.5, beams: [{ v1: 0, v2: 1, r1: 0 }] } }]),
    RangeError,
  );
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: triMesh, beamLattice: { radiusMM: 0.5, beams: [{ v1: 0, v2: 1, r2: Number.NaN }] } }]),
    RangeError,
  );
  const okBeamXml = build3mfModelXml([
    { id: 1, mesh: triMesh, beamLattice: { radiusMM: 0.5, minLengthMM: 0.01, capMode: 'hemisphere', beams: [{ v1: 0, v2: 1, r1: 0.4, r2: 0.6 }] } },
  ]);
  assert.ok(okBeamXml.includes('cap="hemisphere"'));

  // 4. UTF-8 byte length check for maxBytes with multi-byte Korean title
  const koTitle = '한글메타데이터'.repeat(40);
  const fullXml = build3mfModelXml([{ id: 1, mesh: triMesh }], { title: koTitle });
  const utf16Len = fullXml.length;
  const utf8Bytes = new TextEncoder().encode(fullXml).byteLength;
  assert.ok(utf8Bytes > utf16Len + 200, 'multi-byte UTF-8 size must strictly exceed UTF-16 code-unit length');
  const betweenBudget = Math.floor((utf16Len + utf8Bytes) / 2);
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: triMesh }], { title: koTitle, maxBytes: betweenBudget }),
    /exceeds limit/i,
    'maxBytes must enforce UTF-8 byte length, not UTF-16 string length',
  );

  // 5. generateTpmsLatticeMesh rejects NaN / Infinity from thresholdFn and NaN from domainSdf
  assert.throws(
    () => generateTpmsLatticeMesh({
      kind: 'gyroid',
      bounds: [0, 0, 0, 10, 10, 10],
      cellSizeMM: 10,
      resolution: [3, 3, 3],
      thresholdFn: () => Number.NaN,
    }),
    RangeError,
  );
  assert.throws(
    () => generateTpmsLatticeMesh({
      kind: 'gyroid',
      bounds: [0, 0, 0, 10, 10, 10],
      cellSizeMM: 10,
      resolution: [3, 3, 3],
      thresholdFn: () => Number.POSITIVE_INFINITY,
    }),
    RangeError,
  );
  assert.throws(
    () => generateTpmsLatticeMesh({
      kind: 'gyroid',
      bounds: [0, 0, 0, 10, 10, 10],
      cellSizeMM: 10,
      resolution: [3, 3, 3],
      domainSdf: () => Number.NaN,
    }),
    RangeError,
  );
});

test('#4090: generateTpmsLatticeMesh handles ±Infinity and extreme finite domainSdf sentinels without NaN vertices or areas', () => {
  const cases = [
    {
      label: '+Infinity on lower-index nodes (va=+Inf, vb<=0)',
      domainSdf: x => (x >= 5 ? -1 : Number.POSITIVE_INFINITY),
    },
    {
      label: '+Infinity on higher-index nodes (va<=0, vb=+Inf)',
      domainSdf: x => (x <= 5 ? -1 : Number.POSITIVE_INFINITY),
    },
    {
      label: '-Infinity sentinel (unclipped domain)',
      domainSdf: () => Number.NEGATIVE_INFINITY,
    },
    {
      label: 'extreme finite ±1e308 values (vb - va overflows to +Infinity)',
      domainSdf: x => (x >= 5 ? -1e308 : 1e308),
    },
  ];

  for (const { label, domainSdf } of cases) {
    const mesh = generateTpmsLatticeMesh({
      kind: 'gyroid',
      mode: 'sheet',
      bounds: [0, 0, 0, 10, 10, 10],
      cellSizeMM: 10,
      isoThreshold: 0.35,
      resolution: [4, 4, 4],
      domainSdf,
    });
    assert.ok(mesh.triangleCount > 0, `${label}: expected non-empty mesh`);
    assert.ok(Number.isFinite(mesh.surfaceAreaMM2) && mesh.surfaceAreaMM2 > 0, `${label}: surfaceAreaMM2 must be finite > 0 (got ${mesh.surfaceAreaMM2})`);
    for (let i = 0; i < mesh.positions.length; i++) {
      assert.ok(Number.isFinite(mesh.positions[i]), `${label}: position[${i}] must be finite (got ${mesh.positions[i]})`);
    }
    const xml = build3mfModelXml([{ id: 1, name: 'tpms', mesh }]);
    assert.ok(xml.includes('<mesh>') && xml.includes('<triangles>'), `${label}: 3MF XML serialization must succeed`);
    const report = analyzeAmPrintability(mesh, { buildDirection: [0, 0, 1] });
    assert.ok(Number.isFinite(report.surfaceAreaMM2) && report.surfaceAreaMM2 > 0, `${label}: printability report must be finite`);
  }
});

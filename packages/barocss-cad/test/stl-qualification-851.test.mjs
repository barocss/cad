import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepFromTriangles,
  encodeBinaryStl,
  evaluateCadPart,
  exportStl,
  isMeshBrepError,
  massPropertiesOf,
  outputOf,
  readStl,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

/**
 * Zero-kernel-import independent binary STL parser for XCHG-06 / XCHG-09 qualification.
 * Reads raw little-endian bytes directly via DataView without touching any @barocss/cad reader.
 */
function parseBinaryStlIndependent(bytes) {
  assert.ok(bytes instanceof Uint8Array, 'STL payload must be Uint8Array');
  assert.ok(bytes.byteLength >= 84, `binary STL too short: ${bytes.byteLength}`);
  const header = new TextDecoder('ascii').decode(bytes.subarray(0, 80)).replace(/\0+$/g, '');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triangleCount = view.getUint32(80, true);
  assert.ok(triangleCount > 0, 'binary STL must contain at least one triangle');
  assert.equal(bytes.byteLength, 84 + 50 * triangleCount, 'byte length must match 84 + 50 * count');

  const triangles = [];
  for (let i = 0; i < triangleCount; i++) {
    const base = 84 + i * 50;
    const normal = [
      view.getFloat32(base, true),
      view.getFloat32(base + 4, true),
      view.getFloat32(base + 8, true),
    ];
    const vertices = [0, 1, 2].map(v => [
      view.getFloat32(base + 12 + v * 12, true),
      view.getFloat32(base + 16 + v * 12, true),
      view.getFloat32(base + 20 + v * 12, true),
    ]);
    const attribute = view.getUint16(base + 48, true);
    triangles.push({ normal, vertices, attribute });
  }
  return { header, triangleCount, triangles };
}

/** Zero-kernel-import independent ASCII STL parser. */
function parseAsciiStlIndependent(text) {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  assert.ok(/^solid\b/i.test(lines[0]), 'ASCII STL must begin with solid');
  assert.ok(/^endsolid\b/i.test(lines[lines.length - 1]), 'ASCII STL must end with endsolid');
  const triangles = [];
  let i = 1;
  while (i < lines.length - 1) {
    const fn = lines[i++].match(/^facet\s+normal\s+(\S+)\s+(\S+)\s+(\S+)$/i);
    assert.ok(fn, `expected facet normal at line ${i}`);
    assert.match(lines[i++], /^outer\s+loop$/i);
    const vertices = [];
    for (let k = 0; k < 3; k++) {
      const vm = lines[i++].match(/^vertex\s+(\S+)\s+(\S+)\s+(\S+)$/i);
      assert.ok(vm, `expected vertex at line ${i}`);
      vertices.push([Number(vm[1]), Number(vm[2]), Number(vm[3])]);
    }
    assert.match(lines[i++], /^endloop$/i);
    assert.match(lines[i++], /^endfacet$/i);
    triangles.push({ normal: [Number(fn[1]), Number(fn[2]), Number(fn[3])], vertices, attribute: 0 });
  }
  return { triangleCount: triangles.length, triangles };
}

function serializeAsciiStlIndependent(parsed, name = 'native_part') {
  const out = [`solid ${name}`];
  for (const tri of parsed.triangles) {
    out.push(`  facet normal ${tri.normal.join(' ')}`);
    out.push('    outer loop');
    for (const v of tri.vertices) out.push(`      vertex ${v.join(' ')}`);
    out.push('    endloop');
    out.push('  endfacet');
  }
  out.push(`endsolid ${name}`);
  return out.join('\n') + '\n';
}

function inspectStlTopologyAndGeometry(triangles) {
  const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const keyOf = p => `${p[0]},${p[1]},${p[2]}`;

  const vertices = new Set();
  const edges = new Map();
  const neighbors = new Map();
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let signedVolume6 = 0;
  let maxNormalDeviation = 0;

  for (const tri of triangles) {
    assert.equal(tri.attribute, 0, 'binary STL attribute byte count must be zero');
    const [a, b, c] = tri.vertices;
    for (const p of [a, b, c]) {
      assert.ok(p.every(Number.isFinite), 'all vertex coordinates must be finite');
      vertices.add(keyOf(p));
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p[k]);
        max[k] = Math.max(max[k], p[k]);
      }
    }
    assert.ok(tri.normal.every(Number.isFinite), 'all normals must be finite');
    const cp = cross(sub(b, a), sub(c, a));
    const area2 = Math.hypot(...cp);
    assert.ok(area2 > 0, 'exported triangle must have positive area');
    const expectedNormal = cp.map(v => v / area2);
    const nLen = Math.hypot(...tri.normal);
    assert.ok(Math.abs(nLen - 1) <= 1e-6, `normal must be unit length, got ${nLen}`);
    const dotAlign = dot(tri.normal, expectedNormal);
    assert.ok(dotAlign > 0.999999, `normal must agree with triangle winding, dot=${dotAlign}`);
    maxNormalDeviation = Math.max(maxNormalDeviation, Math.hypot(...sub(tri.normal, expectedNormal)));

    signedVolume6 += dot(a, cross(b, c));

    for (let k = 0; k < 3; k++) {
      const u = keyOf(tri.vertices[k]);
      const v = keyOf(tri.vertices[(k + 1) % 3]);
      const eKey = u < v ? `${u}|${v}` : `${v}|${u}`;
      const edge = edges.get(eKey) ?? { uses: 0, dir: 0 };
      edge.uses++;
      edge.dir += u < v ? 1 : -1;
      edges.set(eKey, edge);
      for (const [from, to] of [[u, v], [v, u]]) {
        let adj = neighbors.get(from);
        if (!adj) { adj = new Set(); neighbors.set(from, adj); }
        adj.add(to);
      }
    }
  }

  let nonManifoldEdges = 0;
  let openEdges = 0;
  let inconsistentEdges = 0;
  for (const edge of edges.values()) {
    if (edge.uses === 1) openEdges++;
    else if (edge.uses !== 2) nonManifoldEdges++;
    if (edge.uses === 2 && edge.dir !== 0) inconsistentEdges++;
  }
  assert.equal(openEdges, 0, 'STL must be watertight (0 open edges)');
  assert.equal(nonManifoldEdges, 0, 'STL must be manifold (0 non-manifold edges)');
  assert.equal(inconsistentEdges, 0, 'STL must be consistently wound (0 flipped shared edges)');

  const start = keyOf(triangles[0].vertices[0]);
  const visited = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const cur = queue.pop();
    for (const next of neighbors.get(cur) ?? []) {
      if (!visited.has(next)) { visited.add(next); queue.push(next); }
    }
  }
  assert.equal(visited.size, vertices.size, 'STL must be one connected component');

  return {
    vertices: vertices.size,
    edges: edges.size,
    triangles: triangles.length,
    eulerCharacteristic: vertices.size - edges.size + triangles.length,
    bounds: { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] },
    signedVolume: signedVolume6 / 6,
    maxNormalDeviation,
  };
}

function measureHoleRimSagitta(triangles, cx, cy, radius, zPlane) {
  const tol = 1e-4;
  let maxSagitta = 0;
  let rimEdgeCount = 0;
  const seen = new Set();
  for (const tri of triangles) {
    for (let k = 0; k < 3; k++) {
      const a = tri.vertices[k], b = tri.vertices[(k + 1) % 3];
      if (Math.abs(a[2] - zPlane) > tol || Math.abs(b[2] - zPlane) > tol) continue;
      const ra = Math.hypot(a[0] - cx, a[1] - cy);
      const rb = Math.hypot(b[0] - cx, b[1] - cy);
      if (Math.abs(ra - radius) > tol || Math.abs(rb - radius) > tol) continue;
      const ka = `${a[0]},${a[1]}`, kb = `${b[0]},${b[1]}`;
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rimEdgeCount++;
      const midR = Math.hypot((a[0] + b[0]) / 2 - cx, (a[1] + b[1]) / 2 - cy);
      maxSagitta = Math.max(maxSagitta, radius - midR);
    }
  }
  return { rimEdgeCount, maxSagitta };
}

test('XCHG-06 / XCHG-08: native curved+planar part STL export matches independent binary & ASCII readback and declared chord sagitta', () => {
  // Supported native part: 40 x 30 x 12 mm block with R=5 mm through-hole at (20, 15).
  const nativePart = part('mounting-plate')
    .box({ w: 40, d: 30, h: 12 })
    .hole(b => b.faces().facing('+z'), { d: 10, x: 20, y: 15 });

  const evaluated = evaluateCadPart(nativePart.doc);
  const output = outputOf(evaluated, evaluated.outputs[0].id);
  const nativeMass = massPropertiesOf(output, 1);
  const analyticVolume = 40 * 30 * 12 - Math.PI * 25 * 12;
  assert.ok(Math.abs(nativeMass.volume - analyticVolume) < 1e-6, 'native control volume matches analytic formula');

  let prevTriangles = 0;
  let prevSagitta = Infinity;
  let prevVolumeError = Infinity;

  for (const q of [8, 16, 32]) {
    const bytes = exportStl(output, { segmentsPerQuarter: q });
    const parsed = parseBinaryStlIndependent(bytes);
    assert.match(parsed.header, /\(mm\)/, 'binary STL header declares mm');
    assert.ok(!/^solid\b/i.test(parsed.header), 'binary STL header must not start with ASCII "solid"');

    const metrics = inspectStlTopologyAndGeometry(parsed.triangles);
    assert.equal(metrics.eulerCharacteristic, 0, 'genus-1 holed solid has Euler characteristic 0');
    assert.ok(metrics.triangles > prevTriangles, `triangle count increases with q=${q}`);
    prevTriangles = metrics.triangles;

    // Dimensional bounds vs native control [0..40, 0..30, 0..12] mm (Float32 half-ULP at 40 mm is 2^-19 ≈ 1.9e-6 mm).
    const f32Tol = 1e-5;
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(metrics.bounds.min[k] - 0) <= f32Tol);
      assert.ok(Math.abs(metrics.bounds.max[k] - [40, 30, 12][k]) <= f32Tol);
      assert.ok(Math.abs(metrics.bounds.size[k] - [40, 30, 12][k]) <= f32Tol);
    }

    // Volume approaches analytic control monotonically as q doubles.
    const volumeError = Math.abs(metrics.signedVolume - nativeMass.volume);
    assert.ok(metrics.signedVolume > 0 && volumeError < prevVolumeError, `volume error shrinks at q=${q}: ${volumeError}`);
    prevVolumeError = volumeError;

    // Independently measured circular chord sagitta vs declared s = R * (1 - cos(pi / (4 * q))).
    const declaredSagitta = 5 * (1 - Math.cos(Math.PI / (4 * q)));
    const bottomRim = measureHoleRimSagitta(parsed.triangles, 20, 15, 5, 0);
    const topRim = measureHoleRimSagitta(parsed.triangles, 20, 15, 5, 12);
    assert.equal(bottomRim.rimEdgeCount, 4 * q);
    assert.equal(topRim.rimEdgeCount, 4 * q);
    const measuredSagitta = Math.max(bottomRim.maxSagitta, topRim.maxSagitta);
    assert.ok(Math.abs(measuredSagitta - declaredSagitta) <= 1e-5, `sagitta ${measuredSagitta} vs declared ${declaredSagitta}`);
    assert.ok(measuredSagitta < prevSagitta);
    prevSagitta = measuredSagitta;

    // ASCII STL serialization + independent readback matches binary STL and kernel readStl.
    if (q === 16) {
      assert.deepEqual(bytes, exportStl(output), 'default exportStl uses segmentsPerQuarter=16');
      assert.deepEqual(bytes, nativePart.stl(), 'KernelPart.stl() matches exportStl(output)');
      const asciiText = serializeAsciiStlIndependent(parsed, 'mounting_plate');
      const asciiParsed = parseAsciiStlIndependent(asciiText);
      const asciiMetrics = inspectStlTopologyAndGeometry(asciiParsed.triangles);
      assert.equal(asciiMetrics.triangles, metrics.triangles);
      assert.deepEqual(asciiMetrics.bounds, metrics.bounds);
      assert.ok(Math.abs(asciiMetrics.signedVolume - metrics.signedVolume) <= 1e-9);
      assert.deepEqual([...readStl(new TextEncoder().encode(asciiText))], [...readStl(bytes)]);
    }
  }
});

test('XCHG-09: malformed, truncated, NaN/non-finite and empty STL inputs produce typed MESH_BREP refusals', () => {
  const boxVerts = [
    0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0,
    0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10,
  ];
  const boxIndices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ];
  const validBinary = encodeBinaryStl(boxVerts, boxIndices, 'valid box');

  // 1. Empty byte stream & garbage text.
  for (const input of [new Uint8Array(0), new TextEncoder().encode('not an stl payload')]) {
    assert.throws(() => readStl(input), e => isMeshBrepError(e) && e.code === 'MESH_BREP');
  }

  // 2. Empty binary STL (84 bytes, triangle count = 0).
  const emptyBinary = new Uint8Array(84);
  assert.throws(() => readStl(emptyBinary), e => isMeshBrepError(e) && /no triangles/.test(e.message));

  // 3. Truncated binary STL (ordinary header + header starting with "solid" padded with NULs + padded with spaces).
  assert.throws(() => readStl(validBinary.subarray(0, validBinary.length - 10)), e => isMeshBrepError(e));
  const solidHeaderBinary = encodeBinaryStl(boxVerts, boxIndices, 'solid sneaky');
  assert.throws(() => readStl(solidHeaderBinary.subarray(0, solidHeaderBinary.length - 12)), e => isMeshBrepError(e));
  const spacePaddedSolid = solidHeaderBinary.slice(0, solidHeaderBinary.length - 12);
  for (let i = 0; i < 80; i++) if (spacePaddedSolid[i] === 0) spacePaddedSolid[i] = 0x20;
  for (let i = 80; i < spacePaddedSolid.length; i++) if (spacePaddedSolid[i] === 0) spacePaddedSolid[i] = 0x41;
  assert.throws(() => readStl(spacePaddedSolid), e => isMeshBrepError(e));

  // 4. Trailing extra bytes on binary STL.
  const trailing = new Uint8Array(validBinary.length + 4);
  trailing.set(validBinary);
  assert.throws(() => readStl(trailing), e => isMeshBrepError(e));

  // 5. Non-finite coordinates and normals in binary STL (NaN, Infinity, -Infinity).
  for (const badFloat of [NaN, Infinity, -Infinity]) {
    const badVertex = validBinary.slice();
    new DataView(badVertex.buffer).setFloat32(84 + 12, badFloat, true);
    assert.throws(() => readStl(badVertex), e => isMeshBrepError(e) && /coordinate that is not a finite number/.test(e.message));

    const badNormal = validBinary.slice();
    new DataView(badNormal.buffer).setFloat32(84, badFloat, true);
    assert.throws(() => readStl(badNormal), e => isMeshBrepError(e) && /normal that is not a finite number/.test(e.message));
  }

  // 6. Truncated and non-finite ASCII STL inputs.
  const badAsciiCases = [
    'solid truncated\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\n',
    'solid half\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendsolid half\n',
    'solid nanv\nfacet normal 0 0 1\nouter loop\nvertex NaN 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid nanv\n',
    'solid infv\nfacet normal 0 0 1\nouter loop\nvertex Infinity 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid infv\n',
    'solid nann\nfacet normal NaN 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid nann\n',
    'solid missingv\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nendloop\nendfacet\nendsolid missingv\n',
  ];
  for (const text of badAsciiCases) {
    assert.throws(() => readStl(new TextEncoder().encode(text)), e => isMeshBrepError(e), `should reject ASCII: ${text}`);
  }

  // 7. Empty ASCII STL returns 0 triangles from readStl and is explicitly refused by brepFromTriangles.
  const emptyAscii = readStl(new TextEncoder().encode('solid empty\nendsolid empty\n'));
  assert.equal(emptyAscii.length, 0);
  assert.throws(() => brepFromTriangles(emptyAscii, null), e => isMeshBrepError(e) && /fewer than four triangles/.test(e.message));
});

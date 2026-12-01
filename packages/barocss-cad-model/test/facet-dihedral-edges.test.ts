import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, rectanglePart, withNode } from '../src/engine/doc';
import { brepsFor, evaluateDoc } from '../src/engine/evaluate';
import { bodyMesh } from '../src/engine/mesh';

function uvSphere(r: number, segU: number, segV: number) {
  const positions: number[] = [0, 0, r], indices: number[] = [];
  for (let iv = 1; iv < segV; iv++) {
    const phi = (Math.PI * iv) / segV;
    const sp = Math.sin(phi), cp = Math.cos(phi);
    for (let iu = 0; iu < segU; iu++) {
      const th = (2 * Math.PI * iu) / segU;
      positions.push(r * sp * Math.cos(th), r * sp * Math.sin(th), r * cp);
    }
  }
  const south = positions.length / 3;
  positions.push(0, 0, -r);
  const at = (iv: number, iu: number) => 1 + (iv - 1) * segU + (((iu % segU) + segU) % segU);
  for (let iu = 0; iu < segU; iu++) indices.push(0, at(1, iu), at(1, iu + 1));
  for (let iv = 1; iv < segV - 1; iv++) {
    for (let iu = 0; iu < segU; iu++) {
      const a = at(iv, iu), b = at(iv + 1, iu), c = at(iv + 1, iu + 1), d = at(iv, iu + 1);
      indices.push(a, b, c, a, c, d);
    }
  }
  for (let iu = 0; iu < segU; iu++) indices.push(south, at(segV - 1, iu + 1), at(segV - 1, iu));
  return { positions, indices };
}

function lumpyTorus(n: number, m: number) {
  const positions: number[] = [], indices: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const u = (2 * Math.PI * i) / n, v = (2 * Math.PI * j) / m;
      const r = 8 * (1 + 0.15 * Math.sin(3 * u) * Math.cos(2 * v));
      positions.push((25 + r * Math.cos(v)) * Math.cos(u), (25 + r * Math.cos(v)) * Math.sin(u), r * Math.sin(v));
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const a = i * m + j, b = ((i + 1) % n) * m + j;
      const c = ((i + 1) % n) * m + ((j + 1) % m), d = i * m + ((j + 1) % m);
      indices.push(a, b, c, a, c, d);
    }
  }
  return { positions, indices };
}

function facetedCylinder(r: number, h: number, segU: number) {
  const positions: number[] = [0, 0, 0, 0, 0, h], indices: number[] = [];
  for (let iu = 0; iu < segU; iu++) {
    const th = (2 * Math.PI * iu) / segU;
    positions.push(r * Math.cos(th), r * Math.sin(th), 0, r * Math.cos(th), r * Math.sin(th), h);
  }
  for (let iu = 0; iu < segU; iu++) {
    const a = 2 + 2 * iu, b = 2 + 2 * ((iu + 1) % segU);
    indices.push(a, b, b + 1, a, b + 1, a + 1);
    indices.push(0, b, a);
    indices.push(1, a + 1, b + 1);
  }
  return { positions, indices };
}

function facetedBox(sx: number, sy: number, sz: number) {
  const positions = [
    0, 0, 0, sx, 0, 0, sx, sy, 0, 0, sy, 0,
    0, 0, sz, sx, 0, sz, sx, sy, sz, 0, sy, sz,
  ];
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ];
  return { positions, indices };
}

test('#1162 smooth curved facet meshes (sphere and torus) hide interior halved patch seam lines', () => {
  for (const [name, geom] of [
    ['sphere-32x20', uvSphere(20, 32, 20)],
    ['sphere-16x10', uvSphere(20, 16, 10)],
    ['lumpy-torus', lumpyTorus(60, 30)],
  ] as const) {
    const doc = withNode(emptyDoc(), { kind: 'mesh', name, unit: 'mm', representation: 'facets', ...geom });
    const source = brepsFor(doc);
    assert.ok('breps' in source, `${name}: brepsFor failed`);
    assert.equal(source.breps[0].faces.length, 2, `${name}: closed smooth facet B-rep still has 2 halved regions`);
    assert.ok(source.breps[0].edges.length > 0, `${name}: B-rep topology edges remain intact`);

    const evalRes = evaluateDoc(doc, 1);
    assert.ok(evalRes.ok, evalRes.ok ? '' : evalRes.error.detail);
    const display = evalRes.bodies[0].mesh;
    assert.equal(display.edgeLines.length, 0, `${name}: smooth interior facet seam must not emit wireframe lines`);
    assert.equal(display.edgeOfSegment.length, 0, `${name}: edgeOfSegment must be empty`);
    assert.equal(display.edges.length, 0, `${name}: smooth interior seam must not produce display edges`);
    assert.equal(display.faces.length, 2, `${name}: display faces remain intact`);
    // Seam vertices shared by both halved regions must have continuous blended normals (no shading kink).
    const normalsByPos = new Map<string, [number, number, number]>();
    let sharedChecked = 0;
    for (let v = 0; v < display.positions.length / 3; v++) {
      const k = `${display.positions[3 * v]},${display.positions[3 * v + 1]},${display.positions[3 * v + 2]}`;
      const n: [number, number, number] = [display.normals[3 * v], display.normals[3 * v + 1], display.normals[3 * v + 2]];
      const prev = normalsByPos.get(k);
      if (prev) {
        const d = prev[0] * n[0] + prev[1] * n[1] + prev[2] * n[2];
        assert.ok(d > 0.999999, `${name}: shared seam vertex normal mismatch (dot=${d})`);
        sharedChecked++;
      } else normalsByPos.set(k, n);
    }
    assert.ok(sharedChecked > 0, `${name}: expected shared seam vertices between halved regions`);
  }
});

test('#1162 decimated curved facet meshes hide interior seam lines while keeping faces and volume', () => {
  for (const [name, geom, ratio] of [
    ['decimate-sphere-25', uvSphere(20, 40, 24), 0.25],
    ['decimate-sphere-10', uvSphere(20, 40, 24), 0.1],
    ['decimate-torus-20', lumpyTorus(60, 30), 0.2],
  ] as const) {
    const base = withNode(emptyDoc(), { kind: 'mesh', name, unit: 'mm', representation: 'facets', ...geom });
    const doc = withNode(base, { kind: 'decimate', parent: { node: 0, side: 'solid' }, ratio });
    const evalRes = evaluateDoc(doc, 1);
    assert.ok(evalRes.ok, evalRes.ok ? '' : evalRes.error.detail);
    const display = evalRes.bodies[0].mesh;
    assert.equal(display.edgeLines.length, 0, `${name}: decimated curved seam must not emit jagged black lines`);
    assert.equal(display.edges.length, 0, `${name}: decimated curved seam must not emit display edges`);
    assert.ok(display.faces.length >= 2, `${name}: decimated facet regions remain`);
    assert.ok((evalRes.bodies[0].volume ?? 0) > 0, `${name}: volume preserved`);
  }
});

test('#1162 sharp edges on faceted box and cylinder remain intact while smooth cylinder wall has no vertical seam', () => {
  const boxDoc = withNode(emptyDoc(), { kind: 'mesh', name: 'FacetBox', unit: 'mm', representation: 'facets', ...facetedBox(20, 15, 10) });
  const boxEval = evaluateDoc(boxDoc, 1);
  assert.ok(boxEval.ok, boxEval.ok ? '' : boxEval.error.detail);
  const boxMesh = boxEval.bodies[0].mesh;
  assert.equal(boxMesh.faces.length, 6);
  assert.equal(boxMesh.edges.length, 12, 'faceted box must keep all 12 sharp 90° edges');
  assert.equal(boxMesh.edgeLines.length, 12 * 6, 'faceted box must emit 12 line segments');
  assert.ok(boxMesh.edges.every(e => e.straight && e.meshVertices?.length === 2), 'straight meshVertices preserved');

  const cylDoc = withNode(emptyDoc(), { kind: 'mesh', name: 'FacetCyl', unit: 'mm', representation: 'facets', ...facetedCylinder(14, 28, 32) });
  const cylEval = evaluateDoc(cylDoc, 1);
  assert.ok(cylEval.ok, cylEval.ok ? '' : cylEval.error.detail);
  const cylMesh = cylEval.bodies[0].mesh;
  assert.equal(cylMesh.faces.length, 3);
  assert.equal(cylMesh.edges.length, 2, 'faceted cylinder keeps top and bottom cap rims only');
  assert.equal(cylMesh.edgeLines.length, 64 * 6, 'faceted cylinder emits 32 segments per circular cap rim');
  for (let i = 0; i < cylMesh.edgeLines.length; i += 6) {
    const z0 = cylMesh.edgeLines[i + 2], z1 = cylMesh.edgeLines[i + 5];
    assert.ok((Math.abs(z0) < 1e-6 && Math.abs(z1) < 1e-6) || (Math.abs(z0 - 28) < 1e-6 && Math.abs(z1 - 28) < 1e-6),
      `expected only z=0 or z=28 cap rim segments, got z=${z0}..${z1}`);
  }
  const octDoc = withNode(emptyDoc(), { kind: 'mesh', name: 'FacetOctagon', unit: 'mm', representation: 'facets', ...facetedCylinder(14, 24, 8) });
  const octEval = evaluateDoc(octDoc, 1);
  assert.ok(octEval.ok, octEval.ok ? '' : octEval.error.detail);
  const octMesh = octEval.bodies[0].mesh;
  assert.equal(octMesh.faces.length, 10, 'octagonal prism has 8 side walls + 2 caps (45° creases)');
  assert.equal(octMesh.edges.length, 24, 'octagonal prism keeps all 8 vertical 45° edges + 16 cap edges');
});

test('#1162 exact analytic and NURBS B-rep topological edge rendering is completely unaffected', () => {
  const boxDoc = rectanglePart(20, 12, 8);
  const boxSource = brepsFor(boxDoc);
  assert.ok('breps' in boxSource);
  const boxDisplay = bodyMesh(boxSource.breps[0], 1, 8);
  assert.equal(boxDisplay.faces.length, 6);
  assert.equal(boxDisplay.edges.length, 12);
  assert.equal(boxDisplay.edgeLines.length, 12 * 6);
  assert.ok(boxDisplay.edges.every(e => e.nativeJoint && e.nativeLine && e.nativeVertices?.length === 2));

  const cylDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 }),
    { kind: 'extrude', sketch: 0, height: 24 },
  );
  const cylSource = brepsFor(cylDoc);
  assert.ok('breps' in cylSource);
  const cylDisplay = bodyMesh(cylSource.breps[0], 1, 8);
  assert.equal(cylDisplay.faces.length, 3);
  assert.equal(cylDisplay.edges.length, 2, 'analytic cylinder keeps both exact circular rims');
  assert.ok(cylDisplay.edges.every(e => e.nativeCircle && !e.straight), 'nativeCircle metadata untouched');
  assert.ok(cylDisplay.edgeLines.length > 0, 'analytic cylinder emits circular rim segments');

  // Revolve NURBS solid (exact toroidal outer bulge + cylindrical inner bore + planar caps)
  const revDoc = withNode(
    withNode(emptyDoc(), {
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [8, 0] },
        { kind: 'arc', start: [16, 0], center: [16, 6], direction: 'ccw' },
        { kind: 'line', start: [16, 12] },
        { kind: 'line', start: [8, 12] },
      ],
    }),
    { kind: 'revolve', sketch: 0, axis: 'y', angle: 360 },
  );
  const revSource = brepsFor(revDoc);
  assert.ok('breps' in revSource, 'breps' in revSource ? '' : JSON.stringify(revSource.error));
  const revDisplay = bodyMesh(revSource.breps[0], 1, 8);
  // The outer semicircle meets the horizontal caps tangentially (hidden by exact normalAt rule),
  // while the two 90° inner bore rims remain crisp exact circular edges.
  assert.equal(revDisplay.edges.length, 2, 'revolved NURBS solid retains its 2 sharp inner bore rims and hides the 2 tangent joints');
  assert.ok(revDisplay.edgeLines.length > 0);
  assert.ok(revDisplay.faces.every(f => !f.facet));
});

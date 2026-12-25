import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSolidInvariants } from './qa-engine.mjs';

function makeUnitCubeBody(faceCount = 6) {
  const positions = new Float32Array([
    0, 0, 0,
    1, 0, 0,
    1, 1, 0,
    0, 1, 0,
    0, 0, 1,
    1, 0, 1,
    1, 1, 1,
    0, 1, 1,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // -z
    4, 5, 6, 4, 6, 7, // +z
    0, 1, 5, 0, 5, 4, // -y
    2, 3, 7, 2, 7, 6, // +y
    0, 4, 7, 0, 7, 3, // -x
    1, 2, 6, 1, 6, 5, // +x
  ]);
  return {
    volume: 1,
    mesh: {
      positions,
      indices,
      faces: Array.from({ length: faceCount }, (_, i) => ({ id: `f${i}` })),
    },
  };
}

test('INV-6 maxFaces passes within budget and enforces B-Rep face-explosion limit', () => {
  const body = makeUnitCubeBody(6);
  const brepOk = { faces: new Array(6).fill({}) };
  const ok = assertSolidInvariants(body, {
    brep: brepOk,
    checkBrep: () => ({ valid: true, issues: [] }),
    maxFaces: 12,
  });
  assert.equal(ok.faces, 6);
  assert.equal(ok.tris, 12);

  const brepExploded = { faces: new Array(6110).fill({}) };
  assert.throws(
    () =>
      assertSolidInvariants(body, {
        brep: brepExploded,
        checkBrep: () => ({ valid: true, issues: [] }),
        maxFaces: 12,
      }),
    /INV-6: B-Rep face explosion \(6110 > maxFaces 12\)/,
  );
});

test('INV-6 maxFaces falls back to mesh.faces and rejects missing face metadata', () => {
  const body = makeUnitCubeBody(20);
  assert.throws(
    () => assertSolidInvariants(body, { maxFaces: 12 }),
    /INV-6: B-Rep face explosion \(20 > maxFaces 12\)/,
  );

  const noFaceMeta = makeUnitCubeBody(0);
  delete noFaceMeta.mesh.faces;
  assert.throws(
    () => assertSolidInvariants(noFaceMeta, { maxFaces: 12 }),
    /INV-6: maxFaces=12 requested without B-Rep or mesh face metadata/,
  );
});

test('INV-1 strict checkBrep hook fails when B-Rep validity fails', () => {
  const body = makeUnitCubeBody(6);
  assert.throws(
    () =>
      assertSolidInvariants(body, {
        brep: { faces: new Array(6).fill({}) },
        checkBrep: () => ({ valid: false, issues: ['open shell edge'] }),
        maxFaces: 12,
      }),
    /INV-1: strict checkBrep failed: open shell edge/,
  );
});

test('INV-2 rejects non-finite or non-positive body.volume (with and without expectedVolume) and inverted signedVolume', () => {
  for (const badVol of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -5]) {
    const body = makeUnitCubeBody(6);
    body.volume = badVol;
    assert.throws(
      () => assertSolidInvariants(body),
      /INV-2: non-finite or non-positive body\.volume/,
      `expected failure for body.volume=${String(badVol)}`,
    );
    assert.throws(
      () => assertSolidInvariants(body, { allowOpen: true, expectedVolume: 1 }),
      /INV-2: body\.volume=/,
      `expected expectedVolume guard failure for body.volume=${String(badVol)}`,
    );
  }

  // Flip all triangle windings to produce negative signedVolume (-1)
  const inverted = makeUnitCubeBody(6);
  for (let i = 0; i < inverted.mesh.indices.length; i += 3) {
    const tmp = inverted.mesh.indices[i + 1];
    inverted.mesh.indices[i + 1] = inverted.mesh.indices[i + 2];
    inverted.mesh.indices[i + 2] = tmp;
  }
  assert.throws(
    () => assertSolidInvariants(inverted),
    /INV-2: non-positive or non-finite signed volume/,
  );
});

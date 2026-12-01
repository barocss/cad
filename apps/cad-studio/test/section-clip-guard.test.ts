import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { clipMesh } from '@barocss/cad-model/engine/clip';
import type { DisplayMesh } from '@barocss/cad-model/engine/mesh';
import {
  asSection,
  axisPlane,
  clipMeshPlane,
  cutAway,
  hatchSegments,
  isValidSection,
  isValidSectionClip,
  isValidSectionPlane,
} from '../src/viewport/sectionView';
import { ViewportErrorBoundary } from '../src/viewport/ViewportErrorBoundary';

function unitCubeMesh(): DisplayMesh {
  return {
    positions: new Float32Array([
      0, 0, 0, 10, 0, 0, 10, 10, 0,
      0, 0, 0, 10, 10, 0, 0, 10, 0,
    ]),
    normals: new Float32Array([
      0, 0, 1, 0, 0, 1, 0, 0, 1,
      0, 0, 1, 0, 0, 1, 0, 0, 1,
    ]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    faceOfVertex: new Float32Array([0, 0, 0, 0, 0, 0]),
    edgeLines: new Float32Array(0),
    edgeOfSegment: new Float32Array(0),
    faces: [{ index: 0, id: 'f0', name: 'top', kind: 'plane', normal: [0, 0, 1], centroid: [5, 5, 0], area: 100 }],
    edges: [],
    bounds: { min: [0, 0, 0], max: [10, 10, 10] },
  };
}

test('#1151: section plane/section/clip validators reject NaN, Infinity, zero normals, and malformed payloads', () => {
  assert.equal(isValidSectionPlane({ normal: [0, 1, 0], offset: 5 }), true);
  assert.equal(isValidSectionPlane({ normal: [0, 1, 0], offset: NaN }), false);
  assert.equal(isValidSectionPlane({ normal: [0, 1, 0], offset: Infinity }), false);
  assert.equal(isValidSectionPlane({ normal: [0, 1, 0], offset: -Infinity }), false);
  assert.equal(isValidSectionPlane({ normal: [0, 0, 0], offset: 0 }), false);
  assert.equal(isValidSectionPlane({ normal: [NaN, 1, 0], offset: 0 }), false);
  assert.equal(isValidSectionPlane({ normal: [1e-320, 0, 0], offset: 1e10 }), false);
  assert.equal(isValidSectionPlane(null), false);

  assert.equal(isValidSection({ mode: 'plane', planes: [axisPlane('y', 5, 'positive')] }), true);
  assert.equal(isValidSection({ mode: 'plane', planes: [axisPlane('y', NaN, 'positive')] }), false);
  assert.equal(isValidSection({ mode: 'plane', planes: [axisPlane('y', Infinity, 'positive')] }), false);
  assert.equal(isValidSection({ mode: 'plane', planes: [] }), false);
  assert.equal(isValidSection(asSection(NaN as unknown as { axis: 'y'; at: number; keep: 'positive' })), false);

  assert.equal(isValidSectionClip({ planes: [{ normal: [1, 0, 0], offset: 0 }] }), true);
  assert.equal(isValidSectionClip({ planes: [{ normal: [1, 0, 0], offset: NaN }] }), false);
  assert.equal(isValidSectionClip({ planes: [{ normal: [1, 0, 0], offset: -Infinity }] }), false);
  assert.equal(isValidSectionClip({ planes: [] }), false);
});

test('#1151: CPU clipMesh, clipMeshPlane, cutAway, and hatchSegments handle NaN/Infinity without throwing or dropping meshes', () => {
  const mesh = unitCubeMesh();

  assert.equal(clipMesh(mesh, 1, NaN, 'positive', 'cap'), mesh);
  assert.equal(clipMesh(mesh, 1, Infinity, 'positive', 'cap'), mesh);
  assert.equal(clipMesh(mesh, 1, -Infinity, 'negative', 'cap'), mesh);

  assert.equal(clipMeshPlane(mesh, { normal: [0, 1, 0], offset: NaN }, 'cap'), mesh);
  assert.equal(clipMeshPlane(mesh, { normal: [0, 0, 0], offset: 5 }, 'cap'), mesh);
  assert.equal(clipMeshPlane(mesh, { normal: [NaN, 0, 1], offset: 5 }, 'cap'), mesh);

  assert.equal(cutAway(mesh, { mode: 'plane', planes: [{ normal: [0, 1, 0], offset: NaN }] }), false);
  assert.equal(hatchSegments(mesh, [{ normal: [0, 1, 0], offset: NaN }], 45, 2).length, 0);
  assert.equal(hatchSegments(mesh, [{ normal: [0, 1, 0], offset: 5 }], 45, NaN).length, 0);
});

test('#1151: ViewportErrorBoundary renders children normally and exposes getDerivedStateFromError fallback state', () => {
  const html = renderToStaticMarkup(
    createElement(ViewportErrorBoundary, null, createElement('div', { id: 'ok-vp' }, 'viewport-ready')),
  );
  assert.match(html, /viewport-ready/);

  const errState = ViewportErrorBoundary.getDerivedStateFromError(new Error('CLIP_INVALID'));
  assert.equal(errState.error?.message, 'CLIP_INVALID');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { part } from '@barocss/cad/api';
import {
  THREE_CAD_DEFAULTS,
  buildThreeCadGroup,
  createR3fCadBinding,
  createThreeCadMeshData,
  disposeThreeCadGroup,
  highlightThreeFace,
  resolveThreeEdgeHit,
  resolveThreeFaceHit,
  updateThreeCadGroup,
} from '../dist/three.js';
import {
  createThreeCadMeshData as createThreeCadMeshDataFromR3f,
  createR3fCadBinding as createR3fCadBindingFromR3f,
} from '../dist/three-cad-bridge.js';

function makeMountingBlock(width = 60, holeDiameter = 16, filletRadius = 4) {
  return part('MountingBlock')
    .box({ w: width, d: 40, h: 20 })
    .hole((b) => b.faces().facing('+z'), { d: holeDiameter, x: width / 2, y: 20 })
    .fillet((b) => b.edges().parallelTo('z').convex(), { radius: filletRadius });
}

function createTrackedMockThree() {
  const stats = {
    geometriesCreated: 0,
    geometriesDisposed: 0,
    materialsCreated: 0,
    materialsDisposed: 0,
  };

  class MockColor {
    constructor(value) {
      this.value = value;
    }
    set(v) {
      this.value = v;
    }
  }

  class MockBufferAttribute {
    constructor(array, itemSize) {
      this.array = array;
      this.itemSize = itemSize;
      this.count = Math.floor(array.length / itemSize);
      this.needsUpdate = false;
    }
  }

  class MockBufferGeometry {
    constructor() {
      stats.geometriesCreated += 1;
      this.attributes = new Map();
      this.index = null;
      this.groups = [];
      this.disposed = false;
      this.disposeCount = 0;
    }
    setAttribute(name, attr) {
      this.attributes.set(name, attr);
    }
    setIndex(idx) {
      this.index = idx;
    }
    clearGroups() {
      this.groups = [];
    }
    addGroup(start, count, materialIndex = 0) {
      this.groups.push({ start, count, materialIndex });
    }
    computeBoundingBox() {}
    computeBoundingSphere() {}
    dispose() {
      this.disposed = true;
      this.disposeCount += 1;
      stats.geometriesDisposed += 1;
    }
  }

  class MockMaterial {
    constructor(params = {}) {
      stats.materialsCreated += 1;
      this.params = { ...params };
      this.color = new MockColor(params.color ?? 0xffffff);
      this.emissive = new MockColor(params.emissive ?? 0x000000);
      this.opacity = params.opacity ?? 1;
      this.transparent = params.transparent ?? false;
      this.needsUpdate = false;
      this.disposed = false;
      this.disposeCount = 0;
    }
    dispose() {
      this.disposed = true;
      this.disposeCount += 1;
      stats.materialsDisposed += 1;
    }
  }

  class MockObject3D {
    constructor() {
      this.name = '';
      this.userData = {};
      this.children = [];
      this.parent = null;
      this.castShadow = false;
      this.receiveShadow = false;
    }
    add(...objs) {
      for (const obj of objs) {
        obj.parent = this;
        this.children.push(obj);
      }
    }
    remove(...objs) {
      for (const obj of objs) {
        const idx = this.children.indexOf(obj);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          obj.parent = null;
        }
      }
    }
    clear() {
      for (const child of this.children) child.parent = null;
      this.children.length = 0;
    }
    removeFromParent() {
      if (this.parent) this.parent.remove(this);
    }
  }

  class MockGroup extends MockObject3D {}
  class MockMesh extends MockObject3D {
    constructor(geometry, material) {
      super();
      this.geometry = geometry;
      this.material = material;
    }
  }
  class MockLineSegments extends MockObject3D {
    constructor(geometry, material) {
      super();
      this.geometry = geometry;
      this.material = material;
    }
  }

  return {
    stats,
    THREE: {
      Group: MockGroup,
      Mesh: MockMesh,
      LineSegments: MockLineSegments,
      BufferGeometry: MockBufferGeometry,
      BufferAttribute: MockBufferAttribute,
      Float32BufferAttribute: MockBufferAttribute,
      MeshStandardMaterial: MockMaterial,
      LineBasicMaterial: MockMaterial,
    },
  };
}

test('createThreeCadMeshData produces per-B-Rep-face groups, crisp CAD edges, scale & upAxis', () => {
  const block = makeMountingBlock(60, 16, 4);
  const data = createThreeCadMeshData(block);

  // Zero-three ./r3f subpath exports identical implementation
  assert.equal(createThreeCadMeshDataFromR3f, createThreeCadMeshData);
  assert.equal(createR3fCadBindingFromR3f, createR3fCadBinding);

  assert.ok(data.positions instanceof Float32Array);
  assert.ok(data.normals instanceof Float32Array);
  assert.ok(data.indices instanceof Uint32Array);
  assert.ok(data.edgePositions instanceof Float32Array);
  assert.ok(data.vertexCount > 24);
  assert.ok(data.triangleCount > 20);

  // Multi-face B-Rep: 6 box faces + 4 vertical fillets + cylindrical bore face(s)
  assert.ok(data.groups.length >= 11, `expected >= 11 B-Rep faces, got ${data.groups.length}`);
  const planarFaces = data.groups.filter((g) => g.kind === 'plane');
  const curvedFaces = data.groups.filter((g) => g.kind === 'curved');
  assert.ok(planarFaces.length >= 6);
  assert.ok(curvedFaces.length >= 5);

  // Bore face reports exact analytic radius ~8 mm
  const boreFace = curvedFaces.find((g) => g.radius !== undefined && Math.abs(g.radius - 8) < 0.05);
  assert.ok(boreFace, 'expected cylindrical bore face with radius 8mm');
  assert.ok(boreFace.area > 100);

  // Groups partition indices contiguously with no overlap
  let cursor = 0;
  for (const g of data.groups) {
    assert.equal(g.start, cursor);
    assert.ok(g.count > 0 && g.count % 3 === 0);
    assert.equal(g.triangleStart, g.start / 3);
    assert.equal(g.triangleCount, g.count / 3);
    assert.ok(g.faceName.length > 0);
    cursor += g.count;
  }
  assert.equal(cursor, data.indices.length);

  // Crisp B-Rep edges: far fewer edge segments than triangle wireframe (3 * triangleCount)
  assert.ok(data.edgeRanges.length >= 20);
  assert.ok(data.edgeSegmentCount > 0);
  assert.ok(
    data.edgeSegmentCount < data.triangleCount * 2,
    `expected crisp CAD edges (${data.edgeSegmentCount}) far below triangle wireframe (${data.triangleCount * 3})`,
  );
  let vertCursor = 0;
  for (const r of data.edgeRanges) {
    assert.equal(r.vertexStart, vertCursor);
    assert.equal(r.vertexCount, r.segmentCount * 2);
    assert.ok(r.length > 0);
    assert.ok(r.edgeName.length > 0);
    vertCursor += r.vertexCount;
  }
  assert.equal(vertCursor * 3, data.edgePositions.length);

  // Bounds match 60 x 40 x 20 mm
  assert.ok(Math.abs(data.bounds.max[0] - data.bounds.min[0] - 60) < 0.05);
  assert.ok(Math.abs(data.bounds.max[1] - data.bounds.min[1] - 40) < 0.05);
  assert.ok(Math.abs(data.bounds.max[2] - data.bounds.min[2] - 20) < 0.05);

  // Scale (metres) + Y-up coordinate mapping: (x, y, z) -> (x*0.001, z*0.001, -y*0.001)
  const yUpMetres = createThreeCadMeshData(block.doc, { scale: 0.001, upAxis: 'y' });
  assert.equal(yUpMetres.scale, 0.001);
  assert.equal(yUpMetres.upAxis, 'y');
  assert.ok(Math.abs(yUpMetres.bounds.max[0] - 0.06) < 1e-4);
  assert.ok(Math.abs(yUpMetres.bounds.max[1] - 0.02) < 1e-4);
  assert.ok(Math.abs(yUpMetres.bounds.min[2] - -0.04) < 1e-4);
  const topFaceYUp = yUpMetres.groups.find((g) => g.normal[1] > 0.99);
  assert.ok(topFaceYUp, 'expected top face normal mapped to +Y in y-up mode');
});

test('buildThreeCadGroup + real THREE.Raycaster face & edge picking + highlightThreeFace', () => {
  const block = makeMountingBlock(60, 16, 4);
  const group = buildThreeCadGroup(THREE, block, { name: 'DemoBracket' });

  assert.ok(group instanceof THREE.Group);
  assert.equal(group.name, 'DemoBracket');
  assert.equal(group.children.length, 2);

  const meta = group.userData.barocssCad;
  assert.equal(meta.kind, 'barocss-cad-three-group');
  assert.equal(meta.version, 1);
  assert.ok(meta.solidMesh instanceof THREE.Mesh);
  assert.ok(meta.edgeLines instanceof THREE.LineSegments);
  assert.equal(meta.solidMesh.geometry.groups.length, meta.meshData.groups.length);
  assert.ok(Array.isArray(meta.solidMesh.material) && meta.solidMesh.material.length === 2);

  group.updateMatrixWorld(true);

  // 1. Raycast straight down onto the top planar face (x = 12, y = 20, away from center hole at x = 30)
  const topRay = new THREE.Raycaster(new THREE.Vector3(12, 20, 50), new THREE.Vector3(0, 0, -1));
  const topHits = topRay.intersectObject(meta.solidMesh, false);
  assert.ok(topHits.length > 0, 'expected ray hit on top planar face');
  const topPick = resolveThreeFaceHit(topHits[0], meta.meshData);
  assert.ok(topPick);
  assert.equal(topPick.kind, 'plane');
  assert.equal(topPick.surfaceKind, 'plane');
  assert.ok(topPick.normal[2] > 0.99, `expected +Z normal on top face, got ${topPick.normal}`);
  assert.ok(topPick.area > 1500);
  assert.ok(topPick.point && Math.abs(topPick.point[2] - 20) < 0.05);

  // Resolve directly using the Group handle as well
  const topPickFromGroup = resolveThreeFaceHit(topHits[0], group);
  assert.equal(topPickFromGroup?.faceName, topPick.faceName);

  // 2. Raycast horizontally inside the through-hole (from center x=30, y=20, z=10 toward +X)
  const boreRay = new THREE.Raycaster(new THREE.Vector3(30, 20, 10), new THREE.Vector3(1, 0, 0));
  const boreHits = boreRay.intersectObject(meta.solidMesh, false);
  assert.ok(boreHits.length > 0, 'expected ray hit on inner cylindrical bore wall');
  const borePick = resolveThreeFaceHit(boreHits[0], group);
  assert.ok(borePick);
  assert.equal(borePick.kind, 'curved');
  assert.equal(borePick.surfaceKind, 'cylinder');
  assert.ok(borePick.radius !== undefined && Math.abs(borePick.radius - 8) < 0.05);

  // 3. Raycast onto a crisp B-Rep straight edge along the top-front boundary (y = 0, z = 20, x = 30)
  const edgeRay = new THREE.Raycaster(new THREE.Vector3(30, 0, 35), new THREE.Vector3(0, 0, -1));
  edgeRay.params.Line.threshold = 0.5;
  const edgeHits = edgeRay.intersectObject(meta.edgeLines, false);
  assert.ok(edgeHits.length > 0, 'expected ray hit on B-Rep top-front edge LineSegments');
  const edgePick = resolveThreeEdgeHit(edgeHits[0], meta.meshData);
  assert.ok(edgePick);
  assert.equal(edgePick.straight, true);
  assert.equal(edgePick.curveKind, 'line');
  assert.ok(edgePick.length > 40 && edgePick.length <= 60.1);
  assert.equal(edgePick.faces.length, 2);

  // 4. Instant face highlighting & clearing
  const okHighlight = highlightThreeFace(group, borePick.faceName, {
    color: 0xef4444,
    emissive: 0x450a0a,
    opacity: 0.9,
  });
  assert.equal(okHighlight, true);
  assert.equal(meta.highlightedFaceName, borePick.faceName);
  const highlightedCount = meta.solidMesh.geometry.groups.filter((g) => g.materialIndex === 1).length;
  assert.equal(highlightedCount, 1);
  assert.equal(meta.solidMesh.geometry.groups[borePick.faceIndex].materialIndex, 1);
  assert.equal(meta.highlightMaterial.transparent, true);

  assert.equal(highlightThreeFace(group, 'nonexistent.face'), false);
  assert.equal(highlightThreeFace(group, null), true);
  assert.equal(meta.highlightedFaceName, null);
  assert.equal(
    meta.solidMesh.geometry.groups.filter((g) => g.materialIndex === 1).length,
    0,
  );

  disposeThreeCadGroup(group);
  assert.equal(meta.disposed, true);
});

test('updateThreeCadGroup is leak-free across parametric slider drags & disposeThreeCadGroup is idempotent', () => {
  const { THREE: MockTHREE, stats } = createTrackedMockThree();
  const group = buildThreeCadGroup(MockTHREE, makeMountingBlock(50, 12, 3), {
    name: 'SliderPart',
  });
  const meta = group.userData.barocssCad;

  // Initial creation allocates 2 BufferGeometries (solid + edges) and 3 Materials
  assert.equal(stats.geometriesCreated, 2);
  assert.equal(stats.geometriesDisposed, 0);
  assert.equal(stats.materialsCreated, 3);
  assert.equal(stats.materialsDisposed, 0);

  // Highlight top face before dragging slider
  const topFace = meta.meshData.groups.find((g) => g.normal[2] > 0.99);
  assert.ok(topFace);
  assert.equal(highlightThreeFace(group, topFace.faceName), true);

  // Simulate 5 parametric slider updates (width 55 -> 75 mm)
  for (let i = 1; i <= 5; i++) {
    const nextWidth = 50 + i * 5;
    const nextData = updateThreeCadGroup(MockTHREE, group, makeMountingBlock(nextWidth, 12, 3));
    assert.ok(Math.abs(nextData.bounds.max[0] - nextWidth) < 0.05);
    assert.equal(meta.version, 1 + i);
    // Every previous solid + edge geometry MUST be disposed immediately (zero leak)
    assert.equal(stats.geometriesDisposed, i * 2);
    // Materials are reused cleanly without reallocation
    assert.equal(stats.materialsCreated, 3);
    assert.equal(stats.materialsDisposed, 0);
    // Active highlight persists across regeneration when face name survives
    assert.equal(meta.highlightedFaceName, topFace.faceName);
  }

  // Idempotent disposal: calling twice disposes all remaining resources exactly once
  disposeThreeCadGroup(group);
  disposeThreeCadGroup(group);
  assert.equal(stats.geometriesDisposed, stats.geometriesCreated);
  assert.equal(stats.materialsDisposed, stats.materialsCreated);
  assert.equal(group.children.length, 0);

  assert.throws(
    () => updateThreeCadGroup(MockTHREE, group, makeMountingBlock(80, 12, 3)),
    /disposed/,
  );
});

test('createR3fCadBinding provides zero-boilerplate R3F descriptors, geometry appliers & deduplicated pointer handlers', () => {
  const block = makeMountingBlock(60, 16, 4);
  const binding = createR3fCadBinding(block, { color: 0x64748b, highlightColor: 0x38bdf8 });

  assert.equal(binding.solidGeometry.attributes.position.itemSize, 3);
  assert.equal(binding.solidGeometry.attributes.normal.itemSize, 3);
  assert.equal(binding.solidGeometry.index.itemSize, 1);
  assert.equal(binding.edgeGeometry.attributes.position.itemSize, 3);
  assert.equal(binding.materials.base.color, 0x64748b);
  assert.equal(binding.materials.highlight.color, 0x38bdf8);
  assert.equal(binding.materials.edge.color, THREE_CAD_DEFAULTS.edgeColor);

  // Apply directly onto real THREE.BufferGeometry instances
  const solidGeo = new THREE.BufferGeometry();
  const edgeGeo = new THREE.BufferGeometry();
  const targetFace = binding.meshData.groups[0];
  binding.applySolidGeometry(solidGeo, THREE, targetFace.faceName);
  binding.applyEdgeGeometry(edgeGeo, THREE);
  assert.equal(solidGeo.groups.length, binding.meshData.groups.length);
  assert.equal(solidGeo.groups[0].materialIndex, 1);
  assert.equal(edgeGeo.getAttribute('position').count, binding.meshData.edgeSegmentCount * 2);

  assert.equal(binding.setHighlightedFace(solidGeo, null), true);
  assert.equal(solidGeo.groups[0].materialIndex, 0);

  // R3F Face pointer handlers: stopPropagation + hover deduplication across triangles of the same face
  const faceHoverLog = [];
  const faceSelectLog = [];
  let stopCount = 0;
  const faceHandlers = binding.createFacePointerHandlers({
    onHover: (pick) => faceHoverLog.push(pick?.faceName ?? null),
    onSelect: (pick) => faceSelectLog.push(pick?.faceName ?? null),
  });

  const faceA = binding.meshData.groups.find((g) => g.triangleCount >= 2);
  const faceB = binding.meshData.groups.find((g) => g.faceName !== faceA.faceName);
  assert.ok(faceA && faceB);

  const mkEvent = (extra) => ({ ...extra, stopPropagation: () => { stopCount += 1; } });

  // Move across two different triangles belonging to the SAME B-Rep face -> only 1 onHover call!
  faceHandlers.onPointerMove(mkEvent({ faceIndex: faceA.triangleStart }));
  faceHandlers.onPointerMove(mkEvent({ faceIndex: faceA.triangleStart + 1 }));
  // Transition to face B -> 2nd onHover call
  faceHandlers.onPointerMove(mkEvent({ faceIndex: faceB.triangleStart }));
  // Click face B -> onSelect
  faceHandlers.onClick(mkEvent({ faceIndex: faceB.triangleStart }));
  // Pointer out -> clears hover with null
  faceHandlers.onPointerOut(mkEvent({}));
  // Second pointer out -> deduplicated, no extra null
  faceHandlers.onPointerOut(mkEvent({}));

  assert.deepEqual(faceHoverLog, [faceA.faceName, faceB.faceName, null]);
  assert.deepEqual(faceSelectLog, [faceB.faceName]);
  assert.equal(stopCount, 6);

  // R3F Edge pointer handlers
  const edgeHoverLog = [];
  const edgeSelectLog = [];
  const edgeHandlers = binding.createEdgePointerHandlers({
    onHover: (pick) => edgeHoverLog.push(pick?.edgeName ?? null),
    onSelect: (pick) => edgeSelectLog.push(pick?.edgeName ?? null),
  });
  const edge0 = binding.meshData.edgeRanges[0];
  edgeHandlers.onPointerMove(mkEvent({ index: edge0.vertexStart }));
  edgeHandlers.onPointerMove(mkEvent({ index: edge0.vertexStart + 1 }));
  edgeHandlers.onClick(mkEvent({ index: edge0.vertexStart }));
  edgeHandlers.onPointerOut(mkEvent({}));

  assert.deepEqual(edgeHoverLog, [edge0.edgeName, null]);
  assert.deepEqual(edgeSelectLog, [edge0.edgeName]);

  solidGeo.dispose();
  edgeGeo.dispose();
});

test('#3788: updateThreeCadGroup tracks lazily created edgeMaterial on showEdges false -> true, applies edgeColor, and disposes with zero GPU leak', () => {
  const { stats, THREE: MockTHREE } = createTrackedMockThree();
  const block = makeMountingBlock(50, 12, 3);

  const group = buildThreeCadGroup(MockTHREE, block, { showEdges: false });
  const data = group.userData.barocssCad;
  assert.equal(data.edgeLines, null);
  assert.equal(data.edgeMaterial, null);
  assert.equal(stats.materialsCreated, 2);

  // Lazy-create edgeLines & edgeMaterial
  updateThreeCadGroup(MockTHREE, group, block, { showEdges: true, edgeColor: 0x000000 });
  assert.ok(data.edgeLines !== null, 'edgeLines must be created');
  assert.ok(data.edgeMaterial !== null, 'lazily created edgeMaterial must be tracked on data.edgeMaterial');
  assert.equal(data.edgeLines.material, data.edgeMaterial);
  assert.equal(data.edgeMaterial.color.value, 0x000000);
  assert.equal(stats.materialsCreated, 3);

  // Subsequent edgeColor update must mutate the tracked edgeMaterial in place without allocating duplicates
  updateThreeCadGroup(MockTHREE, group, makeMountingBlock(60, 12, 3), { edgeColor: 0xff0000 });
  assert.equal(data.edgeMaterial.color.value, 0xff0000);
  assert.equal(stats.materialsCreated, 3);

  // Dispose must free ALL created geometries and materials including lazily created edgeMaterial
  disposeThreeCadGroup(group);
  assert.equal(data.edgeMaterial.disposed, true);
  assert.equal(stats.materialsDisposed, stats.materialsCreated, 'zero material leak');
  assert.equal(stats.geometriesDisposed, stats.geometriesCreated, 'zero geometry leak');
});

test('#3788: updateThreeCadGroup applies edgeColor when reusing edgeMaterial across showEdges true -> false -> true toggles (direct and deferred)', () => {
  const { stats, THREE: MockTHREE } = createTrackedMockThree();
  const block = makeMountingBlock(45, 10, 2);

  const group = buildThreeCadGroup(MockTHREE, block, { showEdges: true, edgeColor: 0x111111 });
  const data = group.userData.barocssCad;
  const originalEdgeMat = data.edgeMaterial;
  assert.ok(originalEdgeMat !== null);
  assert.equal(originalEdgeMat.color.value, 0x111111);

  // Toggle off
  updateThreeCadGroup(MockTHREE, group, block, { showEdges: false });
  assert.equal(data.edgeLines, null);
  assert.equal(data.edgeMaterial, originalEdgeMat);

  // Toggle back on with new edgeColor
  updateThreeCadGroup(MockTHREE, group, block, { showEdges: true, edgeColor: 0x00ff00 });
  assert.equal(data.edgeMaterial, originalEdgeMat);
  assert.equal(data.edgeLines.material, originalEdgeMat);
  assert.equal(originalEdgeMat.color.value, 0x00ff00, 'reused edgeMaterial must receive new edgeColor');
  assert.equal(stats.materialsCreated, 3);

  // Change edgeColor while hidden, then re-enable without repeating edgeColor
  updateThreeCadGroup(MockTHREE, group, block, { showEdges: false, edgeColor: 0x123456 });
  updateThreeCadGroup(MockTHREE, group, block, { showEdges: true });
  assert.equal(originalEdgeMat.color.value, 0x123456, 'deferred edgeColor saved while hidden must apply when re-enabled');

  disposeThreeCadGroup(group);
  assert.equal(stats.materialsDisposed, stats.materialsCreated);
  assert.equal(stats.geometriesDisposed, stats.geometriesCreated);
});

test('#3788: real Three.js LineBasicMaterial color updates cleanly across showEdges toggles', () => {
  const block = makeMountingBlock(40, 10, 2);
  const group = buildThreeCadGroup(THREE, block, { showEdges: false });
  const data = group.userData.barocssCad;
  assert.equal(data.edgeMaterial, null);

  updateThreeCadGroup(THREE, group, block, { showEdges: true, edgeColor: 0x224466 });
  assert.ok(data.edgeMaterial !== null);
  assert.equal(data.edgeMaterial.color.getHex(), 0x224466);

  updateThreeCadGroup(THREE, group, block, { showEdges: false });
  updateThreeCadGroup(THREE, group, block, { showEdges: true, edgeColor: 0xff3300 });
  assert.equal(data.edgeMaterial.color.getHex(), 0xff3300);

  disposeThreeCadGroup(group);
  assert.equal(data.disposed, true);
});

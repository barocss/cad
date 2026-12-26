import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import {
  applyDocBatchFasteners,
  countDocFastenerBom,
  previewDocBatchFasteners,
} from '../src/assembly';
import { circleHoleLoop } from '../src/sketch';

function plateDoc(circles: { c: [number, number]; r: number }[], height = 6): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    points: [[0, 0], [90, 0], [90, 55], [0, 55]],
    holes: circles.map(c => circleHoleLoop(c.c[0], c.c[1], c.r)),
    outline: {
      points: [[0, 0], [90, 0], [90, 55], [0, 55]],
      circles,
    },
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  return doc;
}

function makeFiveHoleTwoPlateAssembly(): StudioDoc {
  const topCircles = [
    { c: [15, 15] as [number, number], r: 2.75 }, // h1: M5 ready
    { c: [45, 15] as [number, number], r: 2.75 }, // h2: M5 ready
    { c: [75, 15] as [number, number], r: 2.75 }, // h3: M5 occupied
    { c: [15, 40] as [number, number], r: 2.75 }, // h4: misaligned (0.6mm offset in bottom plate)
    { c: [45, 40] as [number, number], r: 3.65 }, // h5: Ø7.3 unsupported spec
  ];
  const botCircles = [
    { c: [15, 15] as [number, number], r: 2.75 },
    { c: [45, 15] as [number, number], r: 2.75 },
    { c: [75, 15] as [number, number], r: 2.75 },
    { c: [15.6, 40] as [number, number], r: 2.75 },
    { c: [45, 40] as [number, number], r: 3.65 },
  ];

  // Existing fastener occupying h3 (75, 15).
  let boltDoc = emptyDoc();
  boltDoc = withNode(boltDoc, {
    kind: 'sketch',
    profile: 'circle',
    plane: { origin: [0, 0, -18], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    center: [0, 0],
    radius: 2.5,
  });
  boltDoc = withNode(boltDoc, { kind: 'extrude', sketch: 0, height: 21 });

  const instances: NonNullable<StudioDoc['instances']> = [
    { id: 'plate_bottom', name: 'Bottom Plate (5 holes)', position: [0, 0, 0], rotation: [0, 0, 0], color: '#64748b', doc: plateDoc(botCircles, 6) },
    { id: 'plate_top', name: 'Top Plate (5 holes)', position: [0, 0, 6], rotation: [0, 0, 0], color: '#94a3b8', doc: plateDoc(topCircles, 6) },
    {
      id: 'fastener_existing_h3',
      name: 'M5x18 (Bolt+Washer+Nut) @ h3',
      position: [75, 15, 12],
      rotation: [0, 0, 0],
      color: '#38bdf8',
      part: { id: 'fastener:M5x18 (Bolt+Washer+Nut)', rev: 'existing-h3', source: 'plate_top/h3::plate_bottom/h3' },
      doc: boltDoc,
    },
  ];

  return {
    ...emptyDoc(),
    parameters: { batchFastenerScope: 1 },
    instances,
  };
}

test('#1311 Studio end-to-end: 5-hole two-plate preview, Cancel unchanged, stale-revision refusal, atomic batch apply, .bcad reopen & BOM count', async () => {
  const doc = makeFiveHoleTwoPlateAssembly();
  const docJsonBefore = JSON.stringify(doc);

  const preview = previewDocBatchFasteners(doc);
  assert.ok(preview);
  assert.equal(preview.readyCount, 2);
  assert.equal(preview.occupiedCount, 1);
  assert.equal(preview.misalignedCount, 1);
  assert.equal(preview.unsupportedSpecCount, 1);
  // Preview does NOT mutate doc (Cancel guarantee).
  assert.equal(JSON.stringify(doc), docJsonBefore);

  const readyRows = preview.rows.filter(r => r.status === 'ready');
  assert.deepEqual(readyRows.map(r => r.holeAId), ['h1', 'h2']);

  // Stale-revision refusal: editing a plate hole after preview must refuse applying the old proposal.
  const editedDoc: StudioDoc = structuredClone(doc);
  const topSketch = editedDoc.instances![1].doc.nodes[0];
  if (topSketch.kind === 'sketch' && topSketch.profile === 'polygon' && topSketch.outline?.circles) {
    topSketch.outline.circles[0].c = [16, 15];
  }
  const staleRes = applyDocBatchFasteners(editedDoc, preview, readyRows.map(r => r.rowId));
  assert.equal(staleRes.ok, false);
  if (!staleRes.ok) assert.equal(staleRes.code, 'BATCH_FASTENER_STALE_REVISION');

  // Atomic apply of both ready rows -> 1 existing + 2 placed = 3 fasteners in BOM, with assembly path & hole refs!
  const applied = applyDocBatchFasteners(doc, preview, readyRows.map(r => r.rowId));
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  assert.equal(applied.placedCount, 2);
  assert.equal(applied.bomBySpec['M5x18 (Bolt+Washer+Nut)'], 3);

  // Verify each placed fastener carries assembly path/hole refs and builds valid 3D B-Rep.
  for (const id of applied.placedInstanceIds) {
    const inst = applied.doc.instances!.find(i => i.id === id);
    assert.ok(inst?.part?.source?.includes('plate_top/') && inst.part.source.includes('::plate_bottom/'));
    const evalInst = evaluateDoc(inst.doc, 1);
    assert.ok(evalInst.ok, evalInst.ok ? '' : evalInst.error.detail);
    assert.ok((evalInst.bodies[0].volume ?? 0) > 300);
  }

  // Fresh .bcad save + reopen preserves all placed fasteners and exact BOM count (3).
  const reopened = await readStudioFile(encodeStudioFile(applied.doc));
  assert.ok('doc' in reopened, `reopen failed: ${JSON.stringify(reopened)}`);
  assert.equal(countDocFastenerBom(reopened.doc)['M5x18 (Bolt+Washer+Nut)'], 3);
  const postPreview = previewDocBatchFasteners(reopened.doc);
  assert.equal(postPreview?.readyCount, 0, 'all standard aligned holes are now occupied after reopen');
  assert.equal(postPreview?.occupiedCount, 3);
});

test('#5267: 3D-rotated two-plate batch fasteners transform hole frames, orient inverted/vertical plates, gate 3D occupancy, and invalidate on rotation', () => {
  // 1. Horizontal plates rotated +90 deg around Z at pos=[10, 20, 6] with local hole [30, 0] -> world [10, 50, 12]
  const circles = [{ c: [30, 0] as [number, number], r: 2.75 }];
  const zRotDoc: StudioDoc = {
    ...emptyDoc(),
    parameters: { batchFastenerScope: 1 },
    instances: [
      { id: 'plate_bottom', name: 'Bottom', position: [10, 20, 0], rotation: [0, 0, 90], doc: plateDoc(circles, 6) },
      { id: 'plate_top', name: 'Top', position: [10, 20, 6], rotation: [0, 0, 90], doc: plateDoc(circles, 6) },
    ],
  };
  const zPrev = previewDocBatchFasteners(zRotDoc)!;
  assert.equal(zPrev.readyCount, 1);
  const zOrigin = zPrev.rows[0].placementOriginMM!;
  assert.ok(Math.hypot(zOrigin[0] - 10, zOrigin[1] - 50, zOrigin[2] - 12) < 1e-4, `got ${JSON.stringify(zOrigin)}`);

  // Rotation revision invalidation: rotating a plate after preview must fail with BATCH_FASTENER_STALE_REVISION
  const rotatedAfter: StudioDoc = {
    ...zRotDoc,
    instances: zRotDoc.instances!.map(i => (i.id === 'plate_top' ? { ...i, rotation: [0, 0, 45] as [number, number, number] } : i)),
  };
  const staleRot = applyDocBatchFasteners(rotatedAfter, zPrev, [zPrev.rows[0].rowId]);
  assert.equal(staleRot.ok, false);
  if (!staleRot.ok) assert.equal(staleRot.code, 'BATCH_FASTENER_STALE_REVISION');

  // 2. Vertical flange plates pitched +90 deg around Y -> axis [+1, 0, 0], placed fastener Euler aligns local +Z to [+1, 0, 0]
  const flangeDoc: StudioDoc = {
    ...emptyDoc(),
    parameters: { batchFastenerScope: 1 },
    instances: [
      { id: 'plate_bottom', name: 'Flange B', position: [0, 0, 0], rotation: [0, 90, 0], doc: plateDoc(circles, 6) },
      { id: 'plate_top', name: 'Flange A', position: [6, 0, 0], rotation: [0, 90, 0], doc: plateDoc(circles, 6) },
    ],
  };
  const flangePrev = previewDocBatchFasteners(flangeDoc)!;
  assert.equal(flangePrev.readyCount, 1);
  assert.ok(Math.abs(flangePrev.rows[0].placementAxis![0] - 1) < 1e-5, `axis=${JSON.stringify(flangePrev.rows[0].placementAxis)}`);
  const flangeApplied = applyDocBatchFasteners(flangeDoc, flangePrev, [flangePrev.rows[0].rowId]);
  assert.equal(flangeApplied.ok, true);
  if (flangeApplied.ok) {
    const bolt = flangeApplied.doc.instances!.find(i => i.id === flangeApplied.placedInstanceIds[0])!;
    assert.ok(Math.abs(bolt.rotation[1] - 90) < 1e-4, `expected bolt pitch ~90 deg, got ${JSON.stringify(bolt.rotation)}`);
    const recheck = previewDocBatchFasteners(flangeApplied.doc)!;
    assert.equal(recheck.occupiedCount, 1, 'placed rotated fastener marks its own 3D hole occupied');
  }

  // 3. Inverted clamping plate (flipped 180 deg around X at z=12) still orients bolt outward (+Z) with head at z=12
  const invDoc: StudioDoc = {
    ...emptyDoc(),
    parameters: { batchFastenerScope: 1 },
    instances: [
      { id: 'plate_bottom', name: 'Bottom', position: [0, 0, 0], rotation: [0, 0, 0], doc: plateDoc([{ c: [20, 0], r: 2.75 }], 6) },
      { id: 'plate_top', name: 'Inverted Top', position: [0, 0, 12], rotation: [180, 0, 0], doc: plateDoc([{ c: [20, 0], r: 2.75 }], 6) },
    ],
  };
  const invPrev = previewDocBatchFasteners(invDoc)!;
  assert.equal(invPrev.readyCount, 1);
  assert.ok(Math.abs(invPrev.rows[0].placementOriginMM![2] - 12) < 1e-4);
  assert.ok(Math.abs(invPrev.rows[0].placementAxis![2] - 1) < 1e-4);

  // 4. Multi-deck 3D occupancy: bolt 100 mm higher on an upper deck must NOT mark lower-deck coaxial holes as occupied
  const deckDoc: StudioDoc = {
    ...emptyDoc(),
    parameters: { batchFastenerScope: 1 },
    instances: [
      { id: 'plate_bottom', name: 'Lower B', position: [0, 0, 0], rotation: [0, 0, 0], doc: plateDoc([{ c: [20, 20], r: 2.75 }], 6) },
      { id: 'plate_top', name: 'Lower A', position: [0, 0, 6], rotation: [0, 0, 0], doc: plateDoc([{ c: [20, 20], r: 2.75 }], 6) },
      {
        id: 'fastener_upper_deck',
        name: 'Upper Deck Bolt',
        position: [20, 20, 112],
        rotation: [0, 0, 0],
        part: { id: 'fastener:M5x18', rev: 'upper', source: 'upper' },
        doc: plateDoc([], 18),
      },
    ],
  };
  const deckPrev = previewDocBatchFasteners(deckDoc)!;
  assert.equal(deckPrev.readyCount, 1, 'upper-deck bolt 100mm above must not occupy lower-deck hole');
  assert.equal(deckPrev.occupiedCount, 0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, faceGeometry } from '@barocss/cad';
import {
  emptyDoc,
  encodeStudioFile,
  placedDoc,
  readStudioFile,
  validateDocumentFrameIsolation,
  validatePartFrameIsolation,
  type LoopSegment,
  type SketchNode,
  type StudioDoc,
} from '../src/doc';
import {
  addPart,
  computeAssemblyInvalidationRadius,
  deriveSketchInAssembly,
  detectDerivedSketchCycles,
  listPublishedElements,
  publishComponentElement,
  resolvePublishedElement,
  unpublishComponentElement,
  updateAssemblyDerivedSketches,
  validateDerivedSketchGraph,
} from '../src/assembly';
import {
  assertSketchEditable,
  breakDerivedSketchLink,
  deriveSketchFromPublished,
  inspectDerivedSketchLinks,
  isReadOnlyDerivedSketch,
  updateDerivedSketches,
  updateWorkspaceDerivedSketches,
} from '../src/sketch';
import { BarocssError, evaluateDoc, partBreps } from '../src/engine';
import { placedBase } from '../src/engine/placedDoc';

/** Exact 2-semicircle analytic circle loop (CCW for outer/region, CW for hole; zero polyline approximation). */
function exactCircleLoop(cx: number, cy: number, r: number, dir: 'ccw' | 'cw' = 'cw'): LoopSegment[] {
  return [
    { kind: 'arc', start: [cx + r, cy], end: [cx - r, cy], center: [cx, cy], direction: dir },
    { kind: 'arc', start: [cx - r, cy], end: [cx + r, cy], center: [cx, cy], direction: dir },
  ];
}

/** Exact CCW rectangle loop centered at origin (`w x h`). */
function exactRectLoop(w: number, h: number): LoopSegment[] {
  const hw = w / 2;
  const hh = h / 2;
  return [
    { kind: 'line', start: [-hw, -hh], end: [hw, -hh] },
    { kind: 'line', start: [hw, -hh], end: [hw, hh] },
    { kind: 'line', start: [hw, hh], end: [-hw, hh] },
    { kind: 'line', start: [-hw, hh], end: [-hw, -hh] },
  ];
}

/** Realistic parameterized PCB component doc with keepout outer loop + 4 exact circular mounting holes + internal sketch + plane. */
function makePcbDoc(opts: {
  keepoutW?: number;
  keepoutH?: number;
  pitchX?: number;
  pitchY?: number;
  holeR?: number;
  sketchName?: string;
  swapHoles?: boolean;
  rotateOuter?: boolean;
  extraCenterHole?: boolean;
} = {}): StudioDoc {
  const keepoutW = opts.keepoutW ?? 60;
  const keepoutH = opts.keepoutH ?? 44;
  const pitchX = opts.pitchX ?? 40;
  const pitchY = opts.pitchY ?? 30;
  const holeR = opts.holeR ?? 2;

  const hx = pitchX / 2;
  const hy = pitchY / 2;

  let outerSegs = exactRectLoop(keepoutW, keepoutH);
  let outerTags = ['e1', 'e2', 'e3', 'e4'];
  if (opts.rotateOuter) {
    outerSegs = [outerSegs[1], outerSegs[2], outerSegs[3], outerSegs[0]];
    outerTags = ['e2', 'e3', 'e4', 'e1'];
  }

  const holeEntries: { loop: LoopSegment[]; tags: string[] }[] = [
    { loop: exactCircleLoop(-hx, -hy, holeR, 'cw'), tags: ['e5a', 'e5b'] },
    { loop: exactCircleLoop(hx, -hy, holeR, 'cw'), tags: ['e6a', 'e6b'] },
    { loop: exactCircleLoop(hx, hy, holeR, 'cw'), tags: ['e7a', 'e7b'] },
    { loop: exactCircleLoop(-hx, hy, holeR, 'cw'), tags: ['e8a', 'e8b'] },
  ];
  if (opts.swapHoles) {
    const tmp = holeEntries[0];
    holeEntries[0] = holeEntries[2];
    holeEntries[2] = tmp;
  }
  if (opts.extraCenterHole) {
    holeEntries.push({ loop: exactCircleLoop(0, 0, holeR, 'cw'), tags: ['e9a', 'e9b'] });
  }

  const mountSketch: SketchNode & { id: string; name: string } = {
    id: 'n0',
    name: opts.sketchName ?? 'PCB Mounting & Keepout',
    kind: 'sketch',
    profile: 'loop',
    segments: outerSegs,
    holes: holeEntries.map(h => h.loop),
    sideTags: {
      outer: outerTags,
      holes: holeEntries.map(h => h.tags),
    },
  };

  // Internal un-published trace sketch (must NOT leak through listPublishedElements)
  const internalSketch: SketchNode & { id: string; name: string } = {
    id: 'n1',
    name: 'Internal Copper Keepout Draft',
    kind: 'sketch',
    profile: 'rectangle',
    min: [-10, -5],
    max: [10, 5],
  };

  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: { keepoutW, keepoutH, pitchX, pitchY, holeR },
    nodes: [
      mountSketch,
      internalSketch,
      {
        id: 'n2',
        name: 'PCB Top Plane',
        kind: 'offset-plane',
        source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
        offset: 1.6,
      },
    ],
    outputs: {},
    nextId: 3,
  };

  doc = publishComponentElement(doc, {
    id: 'pub_pcb_mounts',
    name: 'PCB Mounting & Keepout',
    kind: 'sketch',
    targetRef: 'n0',
    description: 'mounting-holes',
  }).doc;
  doc = publishComponentElement(doc, {
    id: 'pub_pcb_top',
    name: 'PCB Top Datum',
    kind: 'plane',
    targetRef: 'n2',
  }).doc;
  doc = publishComponentElement(doc, {
    id: 'pub_pitch_x',
    name: 'Mounting Pitch X',
    kind: 'parameter',
    targetRef: 'pitchX',
  }).doc;

  return doc;
}

function makeEnclosurePlateDoc(w = 100, h = 80, t = 6, localOnly = false): StudioDoc {
  return {
    ...emptyDoc(),
    ...(localOnly ? { frameIsolation: 'local-only' as const } : {}),
    parameters: { w, h, t },
    nodes: [
      {
        id: 'n0',
        name: 'Enclosure Base Sketch',
        kind: 'sketch',
        profile: 'rectangle',
        min: [-w / 2, -h / 2],
        max: [w / 2, h / 2],
      },
      {
        id: 'n1',
        name: 'Enclosure Base Plate',
        kind: 'extrude',
        sketch: 0,
        height: t,
      },
    ],
    outputs: { b0: { node: 1, side: 'solid' } },
    nextId: 2,
  };
}

test('#3894 AC1: PCB publishes mounting/keepout sketch, enclosure derives boss/cutout, browser lists published-only, and .bcad round-trips', async () => {
  const pcbDoc = makePcbDoc();
  const enclosureBase = makeEnclosurePlateDoc(100, 80, 6, true);

  // Verify published elements resolve cleanly (sketch, plane, parameter)
  const resSk = resolvePublishedElement(pcbDoc, 'pub_pcb_mounts');
  assert.equal(resSk.ok, true);
  if (resSk.ok) assert.equal(resSk.target.kind, 'sketch');

  const resPl = resolvePublishedElement(pcbDoc, 'pub_pcb_top');
  assert.equal(resPl.ok, true);
  if (resPl.ok && resPl.target.kind === 'plane') {
    assert.ok(Math.abs(resPl.target.plane.origin[2] - 1.6) < 1e-9);
  }

  const resParam = resolvePublishedElement(pcbDoc, 'pub_pitch_x');
  assert.equal(resParam.ok, true);
  if (resParam.ok && resParam.target.kind === 'parameter') {
    assert.equal(resParam.target.value, 40);
  }

  // Assembly with PCB + local-only Enclosure
  let asm = emptyDoc();
  const pcbAdd = addPart(asm, {
    name: 'PCB_Board',
    doc: pcbDoc,
    position: [0, 0, 6],
    grounded: true,
    frameIsolation: 'local-only',
  });
  asm = pcbAdd.doc;

  const encAdd = addPart(asm, {
    name: 'Enclosure_Lower',
    doc: enclosureBase,
    position: [0, 0, 0],
    grounded: true,
    frameIsolation: 'local-only',
  });
  asm = encAdd.doc;

  // Assembly browser exposes ONLY published elements (3 from PCB; never internal sketch n1)
  const listed = listPublishedElements(asm);
  assert.equal(listed.length, 3);
  assert.ok(listed.every(e => e.ownerComponentId === pcbAdd.id && e.targetExists));
  assert.ok(!listed.some(e => e.element.sourceRef === 'n1'));

  // Derive PCB sketch directly into local-only Enclosure using relative occurrence transform (z = 6 mm top of enclosure floor)
  const derivedAsm = deriveSketchInAssembly(asm, {
    sourceComponentId: pcbAdd.id,
    targetComponentId: encAdd.id,
    publishedId: 'pub_pcb_mounts',
  });
  asm = derivedAsm.doc;

  // Frame isolation passes with 0 findings because PCB explicitly published `pub_pcb_mounts`!
  const isoFindings = validateDocumentFrameIsolation(asm);
  assert.equal(isoFindings.length, 0, `expected 0 frame-isolation findings, got ${JSON.stringify(isoFindings)}`);

  // Extrude a 4 mm boss frame from the derived sketch onto the enclosure floor (z = 6..10)
  const encInst = asm.instances!.find(i => i.id === encAdd.id)!;
  const encWithBoss: StudioDoc = {
    ...encInst.doc,
    nodes: [
      ...encInst.doc.nodes,
      {
        id: 'n3',
        name: 'PCB Keepout Boss',
        kind: 'extrude',
        sketch: derivedAsm.nodeIndex,
        height: 4,
        op: 'join',
        target: { node: 1, side: 'solid' },
      },
    ],
    outputs: { b0: { node: 3, side: 'solid' } },
    nextId: 4,
  };
  const asmWithBoss: StudioDoc = {
    ...asm,
    instances: asm.instances!.map(i => (i.id === encAdd.id ? { ...i, doc: encWithBoss } : i)),
  };
  const encPlacedInst = asmWithBoss.instances!.find(i => i.id === encAdd.id)!;
  const evaluatedEncDoc = placedDoc(encPlacedInst, asmWithBoss);
  const evalBoss = evaluateDoc(evaluatedEncDoc);
  assert.equal(evalBoss.ok, true, evalBoss.ok ? '' : JSON.stringify(evalBoss.error));
  const body = partBreps(evaluatedEncDoc)[0]?.brep;
  assert.ok(body, 'enclosure body b0 must evaluate');
  assert.equal(checkBrep(body, { strict: true }).valid, true);

  // Exact analytical volume: base plate 100*80*6 + boss (60*44 - 4*pi*2^2) * 4
  const expectedVol = 100 * 80 * 6 + (60 * 44 - 4 * Math.PI * 4) * 4;
  const actualVol = brepMassProperties(body, 1).volume;
  assert.ok(
    Math.abs(actualVol - expectedVol) < 1e-1,
    `expected volume ${expectedVol.toFixed(3)}, got ${actualVol.toFixed(3)}`,
  );

  // Persistent B-Rep side face names carry the exact 1:1 mapped sideTags (e1..e4, e5a..e8b)
  const faceNames = body.faces.map(f => f.name ?? '');
  assert.ok(faceNames.some(n => n.includes('side[e1]')), `outer tag e1 must propagate to boss side face (got: ${faceNames.join(', ')})`);
  assert.ok(faceNames.some(n => n.includes('side[e5a]')), `hole tag e5a must propagate to mounting hole side face (got: ${faceNames.join(', ')})`);

  // .bcad Safe Save & reload round-trip preserves publishedElements & derivedLink intact
  const bytes = encodeStudioFile(asmWithBoss);
  const reopened = await readStudioFile(bytes);
  assert.ok('doc' in reopened, JSON.stringify(reopened));
  const reopenedEnc = reopened.doc.instances!.find(i => i.id === encAdd.id)!;
  const reopenedDerived = reopenedEnc.doc.nodes[derivedAsm.nodeIndex] as SketchNode;
  assert.equal(reopenedDerived.derivedLink?.publishedId, 'pub_pcb_mounts');
  assert.equal(reopenedDerived.derivedLink?.readOnly, true);
  assert.deepEqual(reopenedDerived.derivedLink?.entityIdMap, derivedAsm.entityIdMap);
});

test('#3894 AC2: updating PCB hole spacing & keepout dimensions auto-updates enclosure derived sketch & downstream solid without errors', () => {
  const pcbV1 = makePcbDoc({ keepoutW: 60, keepoutH: 44, pitchX: 40, pitchY: 30, holeR: 2 });
  const encBase = makeEnclosurePlateDoc(120, 90, 6);

  // Derive PCB sketch directly onto enclosure z=6 top face via target-plane mode
  const derived = deriveSketchFromPublished({
    targetDoc: encBase,
    sourceComponentId: 'pcb',
    sourceDoc: pcbV1,
    publishedId: 'pub_pcb_mounts',
    targetPlane: { origin: [0, 0, 6], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });

  // Add boss extrude driven by the derived sketch
  let encDoc: StudioDoc = {
    ...derived.doc,
    nodes: [
      ...derived.doc.nodes,
      {
        id: 'n3',
        name: 'PCB Boss',
        kind: 'extrude',
        sketch: derived.nodeIndex,
        height: 5,
        op: 'join',
        target: { node: 1, side: 'solid' },
      },
    ],
    outputs: { b0: { node: 3, side: 'solid' } },
    nextId: 4,
  };

  // Up-to-date check before edit
  const inspBefore = inspectDerivedSketchLinks(encDoc, { pcb: pcbV1 });
  assert.equal(inspBefore.length, 1);
  assert.equal(inspBefore[0].status, 'up-to-date');

  // Edit PCB: enlarge keepout (60x44 -> 76x56), widen hole pitch (40x30 -> 54x38), enlarge hole radius (2 -> 3)
  const pcbV2 = makePcbDoc({ keepoutW: 76, keepoutH: 56, pitchX: 54, pitchY: 38, holeR: 3 });
  const inspStale = inspectDerivedSketchLinks(encDoc, { pcb: pcbV2 });
  assert.equal(inspStale[0].status, 'out-of-date');

  // Update links in place
  const updated = updateDerivedSketches(encDoc, { pcb: pcbV2 });
  assert.equal(updated.changed, true);
  assert.equal(updated.diagnostics.length, 0);
  assert.equal(updated.reports[0].status, 'up-to-date');
  assert.equal(updated.reports[0].nodeId, derived.nodeId);
  encDoc = updated.doc;

  // Evaluate updated enclosure and confirm exact new analytical volume
  const evalV2 = evaluateDoc(encDoc);
  assert.equal(evalV2.ok, true, evalV2.ok ? '' : JSON.stringify(evalV2.error));
  const bodyV2 = partBreps(encDoc)[0]?.brep;
  assert.ok(bodyV2, 'updated enclosure body must evaluate');
  assert.equal(checkBrep(bodyV2, { strict: true }).valid, true);
  const expectedVolV2 = 120 * 90 * 6 + (76 * 56 - 4 * Math.PI * 9) * 5;
  const actualVolV2 = brepMassProperties(bodyV2, 1).volume;
  assert.ok(
    Math.abs(actualVolV2 - expectedVolV2) < 1e-1,
    `expected updated volume ${expectedVolV2.toFixed(3)}, got ${actualVolV2.toFixed(3)}`,
  );

  // Also test assembly-level update + minimal invalidation radius (unrelated sibling stays cached)
  let asm = emptyDoc();
  const p1 = addPart(asm, { name: 'PCB', doc: pcbV1, position: [0, 0, 6], grounded: true, frameIsolation: 'local-only' });
  asm = p1.doc;
  const p2 = addPart(asm, { name: 'Enclosure', doc: encBase, position: [0, 0, 0], grounded: true, frameIsolation: 'local-only' });
  asm = p2.doc;
  const p3 = addPart(asm, { name: 'UnrelatedCover', doc: makeEnclosurePlateDoc(30, 30, 3, true), position: [150, 0, 0], grounded: true, frameIsolation: 'local-only' });
  asm = p3.doc;

  asm = deriveSketchInAssembly(asm, {
    sourceComponentId: p1.id,
    targetComponentId: p2.id,
    publishedId: 'pub_pcb_mounts',
  }).doc;

  const asmPcbEdited: StudioDoc = {
    ...asm,
    instances: asm.instances!.map(i => (i.id === p1.id ? { ...i, doc: pcbV2 } : i)),
  };
  const plan = computeAssemblyInvalidationRadius(asm, asmPcbEdited, [p1.id]);
  assert.ok(plan.dirtyParts.includes(p1.id));
  assert.ok(plan.dirtyParts.includes(p2.id), 'enclosure with derivedLink from PCB must be marked dirty');
  assert.ok(plan.cachedSiblingParts.includes(p3.id), 'unrelated sibling must stay cached');

  const asmSynced = updateAssemblyDerivedSketches(asmPcbEdited);
  assert.equal(asmSynced.ok, true);
  assert.ok(asmSynced.changedComponents.includes(p2.id));
});

test('#3894 AC3: internal sketch rename & entity reordering preserve publishedId, 1:1 entityIdMap, and B-Rep side tags', () => {
  const pcbV1 = makePcbDoc({ sketchName: 'Mounting Holes Original', swapHoles: false, rotateOuter: false });
  const encBase = makeEnclosurePlateDoc(100, 80, 6);

  const derived = deriveSketchFromPublished({
    targetDoc: encBase,
    sourceComponentId: 'pcb',
    sourceDoc: pcbV1,
    publishedId: 'pub_pcb_mounts',
    targetPlane: { origin: [0, 0, 6], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });

  const encV1: StudioDoc = {
    ...derived.doc,
    nodes: [
      ...derived.doc.nodes,
      {
        id: 'n3',
        name: 'PCB Boss',
        kind: 'extrude',
        sketch: derived.nodeIndex,
        height: 4,
        op: 'join',
        target: { node: 1, side: 'solid' },
      },
    ],
    outputs: { b0: { node: 3, side: 'solid' } },
    nextId: 4,
  };

  // Source PCB renames sketch, swaps holes[0] <-> holes[2], rotates outer loop order, and adds a 5th center hole!
  const pcbReordered = makePcbDoc({
    sketchName: 'Rev3 Completely Renamed Sketch',
    swapHoles: true,
    rotateOuter: true,
    extraCenterHole: true,
  });

  const synced = updateDerivedSketches(encV1, { pcb: pcbReordered });
  assert.equal(synced.diagnostics.length, 0);
  assert.equal(synced.changed, true);

  const updatedNode = synced.doc.nodes[derived.nodeIndex] as SketchNode;
  assert.equal(updatedNode.derivedLink?.publishedId, 'pub_pcb_mounts');

  // Every original source entity tag keeps the EXACT SAME derived tag despite renaming & reordering!
  for (const [srcTag, dstTag] of Object.entries(derived.entityIdMap)) {
    assert.equal(
      updatedNode.derivedLink?.entityIdMap[srcTag],
      dstTag,
      `entityIdMap[${srcTag}] must stay ${dstTag} across rename & reorder`,
    );
  }
  // Newly added 5th hole gets fresh non-colliding derived tags
  assert.ok(updatedNode.derivedLink?.entityIdMap['e9a']);
  assert.ok(updatedNode.derivedLink?.entityIdMap['e9b']);
  // Reordered holes carry their original tags into their new positions
  assert.deepEqual(updatedNode.sideTags?.holes?.[0], [derived.entityIdMap['e7a'], derived.entityIdMap['e7b']]);
  assert.deepEqual(updatedNode.sideTags?.holes?.[2], [derived.entityIdMap['e5a'], derived.entityIdMap['e5b']]);

  // Downstream solid evaluates cleanly and still exposes `n3.side[e5a]` and `n3.side[e1]`
  const evalReordered = evaluateDoc(synced.doc);
  assert.equal(evalReordered.ok, true, evalReordered.ok ? '' : JSON.stringify(evalReordered.error));
  const body = partBreps(synced.doc)[0]?.brep;
  assert.ok(body, 'reordered enclosure body must evaluate');
  const faceNames = body.faces.map(f => f.name ?? '');
  assert.ok(faceNames.some(n => n.includes('side[e5a]')), `expected side[e5a] in ${faceNames.join(', ')}`);
  assert.ok(faceNames.some(n => n.includes('side[e7a]')), `expected side[e7a] in ${faceNames.join(', ')}`);
  assert.ok(faceNames.some(n => n.includes('side[e1]')), `expected side[e1] in ${faceNames.join(', ')}`);
  assert.ok(faceNames.some(n => n.includes('side[e9a]')), `expected side[e9a] in ${faceNames.join(', ')}`);
});

test('#3894 AC4: cycles (A->A, A->B->A, A->B->C->A), deleted published elements, missing sources, read-only guard & break_link', () => {
  const compA0: StudioDoc = publishComponentElement({
    ...emptyDoc(),
    nodes: [{ id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] }],
    nextId: 1,
  }, { id: 'pub_a', name: 'Sketch A', kind: 'sketch', targetRef: 'n0' }).doc;

  const compB0: StudioDoc = publishComponentElement({
    ...emptyDoc(),
    nodes: [{ id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 }],
    nextId: 1,
  }, { id: 'pub_b', name: 'Sketch B', kind: 'sketch', targetRef: 'n0' }).doc;

  const compC0: StudioDoc = publishComponentElement({
    ...emptyDoc(),
    nodes: [{ id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [5, 5] }],
    nextId: 1,
  }, { id: 'pub_c', name: 'Sketch C', kind: 'sketch', targetRef: 'n0' }).doc;

  // 1. Direct self-cycle (A -> A) refused upfront
  assert.throws(
    () => deriveSketchFromPublished({
      targetDoc: compA0,
      targetComponentId: 'A',
      sourceComponentId: 'A',
      sourceDoc: compA0,
      publishedId: 'pub_a',
    }),
    (e: unknown) => e instanceof BarocssError && e.code === 'DERIVED_SKETCH_CYCLE',
  );

  // 2. 2-cycle (A -> B -> A) refused upfront when componentGraph is supplied
  const compBLinked = deriveSketchFromPublished({
    targetDoc: compB0,
    targetComponentId: 'B',
    sourceComponentId: 'A',
    sourceDoc: compA0,
    publishedId: 'pub_a',
    componentGraph: { A: compA0, B: compB0 },
  }).doc;

  assert.throws(
    () => deriveSketchFromPublished({
      targetDoc: compA0,
      targetComponentId: 'A',
      sourceComponentId: 'B',
      sourceDoc: compBLinked,
      publishedId: 'pub_b',
      componentGraph: { A: compA0, B: compBLinked },
    }),
    (e: unknown) => e instanceof BarocssError && e.code === 'DERIVED_SKETCH_CYCLE',
  );

  // 3. 3-cycle (A -> B -> C -> A) constructed without graph is safely caught without crashing!
  const compCLinked = deriveSketchFromPublished({
    targetDoc: compC0,
    sourceComponentId: 'B',
    sourceDoc: compBLinked,
    publishedId: 'pub_b',
  }).doc;
  const compACycle = deriveSketchFromPublished({
    targetDoc: compA0,
    sourceComponentId: 'C',
    sourceDoc: compCLinked,
    publishedId: 'pub_c',
  }).doc;

  const cyclicWorkspace = { A: compACycle, B: compBLinked, C: compCLinked };
  const cycles = detectDerivedSketchCycles(cyclicWorkspace);
  assert.equal(cycles.length, 1);
  assert.equal(cycles[0].length, 4);

  const graphVal = validateDerivedSketchGraph(cyclicWorkspace);
  assert.equal(graphVal.ok, false);
  assert.equal(graphVal.diagnostics[0]?.code, 'DERIVED_SKETCH_CYCLE');

  const wsRes = updateWorkspaceDerivedSketches(cyclicWorkspace);
  assert.equal(wsRes.ok, false);
  assert.equal(wsRes.diagnostics[0]?.code, 'DERIVED_SKETCH_CYCLE');

  // 4. Deleted published element -> graceful diagnostic, zero crash, cached geometry preserved!
  const pcb = makePcbDoc();
  const encDerived = deriveSketchFromPublished({
    targetDoc: makeEnclosurePlateDoc(100, 80, 6),
    sourceComponentId: 'pcb',
    sourceDoc: pcb,
    publishedId: 'pub_pcb_mounts',
  });
  const pcbUnpublished = unpublishComponentElement(pcb, 'pub_pcb_mounts');
  const brokenSync = updateDerivedSketches(encDerived.doc, { pcb: pcbUnpublished });
  assert.equal(brokenSync.changed, false);
  assert.equal(brokenSync.diagnostics.length, 1);
  assert.equal(brokenSync.diagnostics[0].code, 'DERIVED_SKETCH_MISSING_PUBLISHED');
  assert.equal(brokenSync.reports[0].status, 'broken-published');
  // Cached derived sketch still present and intact
  assert.equal((brokenSync.doc.nodes[encDerived.nodeIndex] as SketchNode).profile, 'loop');

  // 5. Deleted underlying sketch node while published entry remains -> DERIVED_SKETCH_MISSING_SOURCE
  const pcbMissingNode: StudioDoc = { ...pcb, nodes: pcb.nodes.slice(1) };
  const missingNodeSync = updateDerivedSketches(encDerived.doc, { pcb: pcbMissingNode });
  assert.equal(missingNodeSync.diagnostics[0]?.code, 'DERIVED_SKETCH_MISSING_SOURCE');
  assert.equal(missingNodeSync.reports[0].status, 'broken-target');

  // 6. Missing source component -> DERIVED_SKETCH_MISSING_SOURCE
  const missingCompSync = updateDerivedSketches(encDerived.doc, {});
  assert.equal(missingCompSync.diagnostics[0]?.code, 'DERIVED_SKETCH_MISSING_SOURCE');
  assert.equal(missingCompSync.reports[0].status, 'missing-source');

  // 7. Read-only guard & safe break_link conversion to editable local sketch
  assert.equal(isReadOnlyDerivedSketch(encDerived.doc.nodes[encDerived.nodeIndex]), true);
  assert.throws(
    () => assertSketchEditable(encDerived.doc, encDerived.nodeId),
    (e: unknown) => e instanceof BarocssError && e.code === 'DERIVED_SKETCH_READONLY',
  );

  const broken = breakDerivedSketchLink(encDerived.doc, encDerived.nodeId);
  assert.equal(broken.broken, true);
  assert.equal(broken.formerLink?.publishedId, 'pub_pcb_mounts');
  assert.equal(isReadOnlyDerivedSketch(broken.doc.nodes[encDerived.nodeIndex]), false);
  assert.doesNotThrow(() => assertSketchEditable(broken.doc, encDerived.nodeId));
  // Further edits on PCB no longer touch the detached local sketch
  const pcbChanged = makePcbDoc({ keepoutW: 90, keepoutH: 70 });
  const afterBreakSync = updateDerivedSketches(broken.doc, { pcb: pcbChanged });
  assert.equal(afterBreakSync.changed, false);
  assert.equal(afterBreakSync.reports.length, 0);
});

test('#3894 adversarial: target-plane orthogonal projection (rotation & anti-parallel flip), non-parallel refusal, explicit mirror/scale, and hostile inputs', () => {
  // Source sketch with a rectangle and a circular arc hole
  const srcRaw = publishComponentElement({
    ...emptyDoc(),
    nodes: [
      {
        id: 'n0',
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [20, 10],
        sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] },
      },
      {
        id: 'n1',
        kind: 'sketch',
        profile: 'loop',
        segments: exactCircleLoop(5, 0, 3, 'ccw'),
        sideTags: { outer: ['a1', 'a2'] },
      },
    ],
    nextId: 2,
  }, { id: 'pub_rect', name: 'Rect', kind: 'sketch', targetRef: 'n0' }).doc;
  const srcDoc = publishComponentElement(srcRaw, { id: 'pub_arc', name: 'Arc', kind: 'sketch', targetRef: 'n1' }).doc;

  // 1. Rotated target-plane projection converts rectangle into exact 4-line loop preserving sideTags
  const rotRes = deriveSketchFromPublished({
    targetDoc: emptyDoc(),
    sourceComponentId: 'src',
    sourceDoc: srcDoc,
    publishedId: 'pub_rect',
    transformMode: 'target-plane',
    targetPlane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    projectOntoTargetPlane: true,
    planeOffset2D: [5, -3],
    planeAngleDeg: 45,
  });
  const rotNode = rotRes.doc.nodes[rotRes.nodeIndex] as SketchNode;
  assert.equal(rotNode.profile, 'loop');
  assert.equal(rotNode.sideTags?.outer.length, 4);

  // 2. Anti-parallel plane normal flips arc direction ('ccw' -> 'cw') analytically
  const antiRes = deriveSketchFromPublished({
    targetDoc: emptyDoc(),
    sourceComponentId: 'src',
    sourceDoc: srcDoc,
    publishedId: 'pub_arc',
    transformMode: 'target-plane',
    targetPlane: { origin: [0, 0, 10], normal: [0, 0, -1], xAxis: [1, 0, 0] },
    projectOntoTargetPlane: true,
  });
  const antiNode = antiRes.doc.nodes[antiRes.nodeIndex] as Extract<SketchNode, { profile: 'loop' }>;
  assert.equal(antiNode.segments[0].kind, 'arc');
  if (antiNode.segments[0].kind === 'arc') {
    assert.equal(antiNode.segments[0].direction, 'cw');
  }

  // 3. Non-parallel target plane projection refuses with DERIVED_SKETCH_PROJECTION
  assert.throws(
    () => deriveSketchFromPublished({
      targetDoc: emptyDoc(),
      sourceComponentId: 'src',
      sourceDoc: srcDoc,
      publishedId: 'pub_arc',
      transformMode: 'target-plane',
      targetPlane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
      projectOntoTargetPlane: true,
    }),
    (e: unknown) => e instanceof BarocssError && e.code === 'DERIVED_SKETCH_PROJECTION',
  );

  // 4. Explicit mirror + scale analytically scales arc & flips direction, matching exact 3D world coords
  const mirrorRes = deriveSketchFromPublished({
    targetDoc: emptyDoc(),
    sourceComponentId: 'src',
    sourceDoc: srcDoc,
    publishedId: 'pub_arc',
    transformMode: 'explicit',
    transform: { mirror: 'yz', scale: 2, translate: [10, 0, 0] },
  });
  const mirrorNode = mirrorRes.doc.nodes[mirrorRes.nodeIndex] as Extract<SketchNode, { profile: 'loop' }>;
  assert.ok(mirrorNode.plane);
  if (mirrorNode.segments[0].kind === 'arc' && mirrorNode.plane) {
    assert.equal(mirrorNode.segments[0].direction, 'cw');
    // Source center [5, 0, 0] -> mirror yz [-5, 0, 0] -> scale 2 [-10, 0, 0] -> translate +10 [0, 0, 0]
    const pl = mirrorNode.plane;
    const c = mirrorNode.segments[0].center as [number, number];
    const worldCenterX = pl.origin[0] + c[0] * pl.xAxis[0];
    assert.ok(Math.abs(worldCenterX - 0) < 1e-9, `expected mirrored world center X=0, got ${worldCenterX}`);
    // Source start [8, 0, 0] -> mirror yz [-8, 0, 0] -> scale 2 [-16, 0, 0] -> translate +10 [-6, 0, 0]
    const s = mirrorNode.segments[0].start as [number, number];
    const worldStartX = pl.origin[0] + s[0] * pl.xAxis[0];
    assert.ok(Math.abs(worldStartX - (-6)) < 1e-9, `expected mirrored world start X=-6, got ${worldStartX}`);
  }

  // 5. Hostile inputs: prototype-polluting IDs & nonexistent targetRef refused
  assert.throws(
    () => publishComponentElement(emptyDoc(), { id: '__proto__', name: 'Bad', kind: 'sketch', targetRef: 'n0' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'PUBLISHED_ELEMENT_INVALID',
  );
  assert.throws(
    () => publishComponentElement(emptyDoc(), { name: 'Missing', kind: 'sketch', targetRef: 'n99' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'PUBLISHED_ELEMENT_INVALID',
  );

  // 6. Cross-part publishedId spoofing inside a local-only part is caught by validateDocumentFrameIsolation
  const spoofingAsm: StudioDoc = {
    ...emptyDoc(),
    instances: [
      {
        id: 'p1',
        name: 'Consumer',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        frameIsolation: 'local-only',
        doc: {
          ...emptyDoc(),
          frameIsolation: 'local-only',
          nodes: [
            {
              id: 'n0',
              kind: 'sketch',
              profile: 'circle',
              center: [0, 0],
              radius: 5,
              derivedLink: {
                version: 1,
                sourceComponentId: 'p3_unpublished',
                publishedId: 'pub_rect', // exists on p2, NOT p3_unpublished!
                sourceFingerprint: '0000000000000000',
                transformMode: 'occurrence',
                entityIdMap: { 'outer:0': 'e1' },
                readOnly: true,
              },
            },
          ],
          nextId: 1,
        },
      },
      { id: 'p2', name: 'Publisher', position: [30, 0, 0], rotation: [0, 0, 0], doc: srcDoc },
      { id: 'p3_unpublished', name: 'Unpublished', position: [60, 0, 0], rotation: [0, 0, 0], doc: emptyDoc() },
    ],
  };
  const spoofFindings = validateDocumentFrameIsolation(spoofingAsm);
  assert.equal(spoofFindings[0]?.code, 'PART_ISOLATED_EXTERNAL_REF');
});

test('#3894 [6] peer-review hardening: mirrored/180deg rect sideTags, live targetPlaneRef, spoofing guards, multi-cycle & listPublishedElements targetExists', () => {
  // 1. 180°-rotated AND mirrored rectangle must preserve exact physical sideTags (e1=bottom, e3=top) without swapping!
  const rectSrc = publishComponentElement({
    ...emptyDoc(),
    nodes: [
      {
        id: 'n0',
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [20, 10],
        sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] },
      },
    ],
    nextId: 1,
  }, { id: 'pub_rect', name: 'Rect', kind: 'sketch', targetRef: 'n0' }).doc;

  // 1a. 180° rotation: bottom edge (y=0) maps to y=0 -> (-20,0)..(0,0); top edge (y=10) maps to y=-10!
  const rot180 = deriveSketchFromPublished({
    targetDoc: emptyDoc(),
    sourceComponentId: 'src',
    sourceDoc: rectSrc,
    publishedId: 'pub_rect',
    transformMode: 'target-plane',
    targetPlane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    planeAngleDeg: 180,
  });
  const rot180Extruded: StudioDoc = {
    ...rot180.doc,
    nodes: [...rot180.doc.nodes, { id: 'n1', kind: 'extrude', sketch: rot180.nodeIndex, height: 5 }],
    outputs: { b0: { node: 1, side: 'solid' } },
    nextId: 2,
  };
  const rot180Body = partBreps(rot180Extruded)[0]!.brep;
  const facePlaneY = (body: typeof rot180Body, tag: string): number => {
    const f = body.faces.find(face => face.name === `n1.side[${tag}]`);
    assert.ok(f, `expected face n1.side[${tag}]`);
    const g = faceGeometry(f);
    assert.equal(g.kind, 'plane');
    return g.o[1];
  };
  assert.ok(Math.abs(facePlaneY(rot180Body, 'e1') - 0) < 1e-6, '180deg e1 must stay on y=0');
  assert.ok(Math.abs(facePlaneY(rot180Body, 'e3') - (-10)) < 1e-6, '180deg e3 must stay on y=-10');

  // 1b. Explicit mirror yz (x -> -x, y unchanged): e1 stays on y=0, e3 stays on y=10 (NOT swapped!)
  const mirRect = deriveSketchFromPublished({
    targetDoc: emptyDoc(),
    sourceComponentId: 'src',
    sourceDoc: rectSrc,
    publishedId: 'pub_rect',
    transformMode: 'explicit',
    transform: { mirror: 'yz' },
  });
  const mirExtruded: StudioDoc = {
    ...mirRect.doc,
    nodes: [...mirRect.doc.nodes, { id: 'n1', kind: 'extrude', sketch: mirRect.nodeIndex, height: 5 }],
    outputs: { b0: { node: 1, side: 'solid' } },
    nextId: 2,
  };
  const mirBody = partBreps(mirExtruded)[0]!.brep;
  assert.ok(Math.abs(facePlaneY(mirBody, 'e1') - 0) < 1e-6, 'mirrored e1 must stay on y=0');
  assert.ok(Math.abs(facePlaneY(mirBody, 'e3') - 10) < 1e-6, 'mirrored e3 must stay on y=10');

  // 2. Live `targetPlaneRef` associativity: moving/deleting target construction plane propagates cleanly!
  const targetWithPlane: StudioDoc = {
    ...emptyDoc(),
    parameters: { planeZ: 12 },
    nodes: [
      {
        id: 'n0',
        kind: 'offset-plane',
        source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
        offset: { parameter: 'planeZ' },
      },
    ],
    nextId: 1,
  };
  const derivedOnRef = deriveSketchFromPublished({
    targetDoc: targetWithPlane,
    sourceComponentId: 'src',
    sourceDoc: rectSrc,
    publishedId: 'pub_rect',
    targetPlaneRef: 0,
  });
  assert.equal(derivedOnRef.derivedLink.targetPlaneRef, 0);
  assert.ok(Math.abs((derivedOnRef.doc.nodes[derivedOnRef.nodeIndex] as SketchNode).plane!.origin[2] - 12) < 1e-9);

  // Move offset-plane parameter planeZ: 12 -> 25
  const movedTarget: StudioDoc = { ...derivedOnRef.doc, parameters: { planeZ: 25 } };
  const inspMoved = inspectDerivedSketchLinks(movedTarget, { src: rectSrc });
  assert.equal(inspMoved[0].status, 'out-of-date');
  const syncedMoved = updateDerivedSketches(movedTarget, { src: rectSrc });
  assert.equal(syncedMoved.changed, true);
  assert.ok(Math.abs((syncedMoved.doc.nodes[derivedOnRef.nodeIndex] as SketchNode).plane!.origin[2] - 25) < 1e-9);

  // Suppressing the referenced target plane reports broken-target gracefully without crashing
  const suppressedPlaneTarget: StudioDoc = {
    ...syncedMoved.doc,
    nodes: syncedMoved.doc.nodes.map((n, i) => (i === 0 ? { ...n, suppressed: true as const } : n)),
  };
  const inspBrokenPlane = inspectDerivedSketchLinks(suppressedPlaneTarget, { src: rectSrc });
  assert.equal(inspBrokenPlane[0].status, 'broken-target');

  // 3. Forged publishedId with matching sourceFeatureId on same part & cross-part dirty-propagation spoofing blocked
  const forgedAsm: StudioDoc = {
    ...emptyDoc(),
    publishedElements: [
      { id: 'pub_rect', name: 'Rect', kind: 'sketch', sourcePart: 'p2', sourceRef: 'n0' },
    ],
    instances: [
      {
        id: 'p1',
        name: 'Consumer',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        frameIsolation: 'local-only',
        doc: {
          ...emptyDoc(),
          frameIsolation: 'local-only',
          nodes: [
            {
              id: 'n0',
              kind: 'sketch',
              profile: 'circle',
              center: [0, 0],
              radius: 5,
              derivedLink: {
                version: 1,
                sourceComponentId: 'p2',
                publishedId: 'pub_forged_not_real',
                sourceFeatureId: 'n0', // matches pub_rect.sourceRef, but publishedId is forged!
                sourceFingerprint: '0000000000000000',
                transformMode: 'occurrence',
                entityIdMap: { 'outer:0': 'e1' },
                readOnly: true,
              },
            },
          ],
          nextId: 1,
        },
      },
      { id: 'p2', name: 'Publisher', position: [30, 0, 0], rotation: [0, 0, 0], doc: rectSrc },
    ],
  };
  assert.equal(validateDocumentFrameIsolation(forgedAsm)[0]?.code, 'PART_ISOLATED_EXTERNAL_REF');

  // Dirty propagation must NOT leak across local-only when pubId belongs to p2 instead of dirty p3
  const dirtySpoofAsm: StudioDoc = {
    ...forgedAsm,
    instances: [
      {
        ...forgedAsm.instances![0],
        doc: {
          ...forgedAsm.instances![0].doc,
          nodes: [
            {
              id: 'n0',
              kind: 'sketch',
              profile: 'circle',
              center: [0, 0],
              radius: 5,
              derivedLink: {
                version: 1,
                sourceComponentId: 'p3',
                publishedId: 'pub_rect', // owned by p2, NOT dirty p3!
                sourceFingerprint: '0000000000000000',
                transformMode: 'occurrence',
                entityIdMap: { 'outer:0': 'e1' },
                readOnly: true,
              },
            },
          ],
        },
      },
      forgedAsm.instances![1],
      { id: 'p3', name: 'DirtyUnpublished', position: [60, 0, 0], rotation: [0, 0, 0], doc: emptyDoc() },
    ],
  };
  const spoofPlan = computeAssemblyInvalidationRadius(dirtySpoofAsm, dirtySpoofAsm, ['p3']);
  assert.equal(spoofPlan.dirtyParts.includes('p1'), false, 'local-only p1 must NOT become dirty via cross-part pubId spoofing');

  // 4. Multi-cycle (`A -> B -> A` AND `A -> C -> A`) flags BOTH links in A, and custom `node.name` survives sync!
  const mkNode = (pubId: string) => publishComponentElement({
    ...emptyDoc(),
    nodes: [{ id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] }],
    nextId: 1,
  }, { id: pubId, name: pubId, kind: 'sketch', targetRef: 'n0' }).doc;

  const baseA = mkNode('pub_a');
  const baseB = mkNode('pub_b');
  const baseC = mkNode('pub_c');
  const compB = deriveSketchFromPublished({ targetDoc: baseB, sourceComponentId: 'A', sourceDoc: baseA, publishedId: 'pub_a' }).doc;
  const compC = deriveSketchFromPublished({ targetDoc: baseC, sourceComponentId: 'A', sourceDoc: baseA, publishedId: 'pub_a' }).doc;
  let compA = deriveSketchFromPublished({ targetDoc: baseA, sourceComponentId: 'B', sourceDoc: compB, publishedId: 'pub_b' }).doc;
  compA = deriveSketchFromPublished({ targetDoc: compA, sourceComponentId: 'C', sourceDoc: compC, publishedId: 'pub_c' }).doc;

  const multiInsp = inspectDerivedSketchLinks(compA, { A: compA, B: compB, C: compC }, { targetComponentId: 'A' });
  assert.equal(multiInsp.length, 2);
  assert.equal(multiInsp[0].status, 'cycle', 'A -> B link must be flagged as cycle');
  assert.equal(multiInsp[1].status, 'cycle', 'A -> C link must ALSO be flagged as cycle (no multi-cycle bypass)');

  const multiUpd = updateDerivedSketches(compA, { A: compA, B: compB, C: compC }, { targetComponentId: 'A' });
  assert.equal(multiUpd.diagnostics.length, 2);
  assert.ok(multiUpd.reports.every(r => r.status === 'cycle'));

  // Preserving custom runtime `node.name` across updateDerivedSketches
  const namedDerived = deriveSketchFromPublished({ targetDoc: emptyDoc(), sourceComponentId: 'src', sourceDoc: rectSrc, publishedId: 'pub_rect' });
  const withCustomName: StudioDoc = {
    ...namedDerived.doc,
    nodes: namedDerived.doc.nodes.map((n, i) => (i === namedDerived.nodeIndex ? { ...n, name: 'Custom Enclosure Outline' } as typeof n : n)),
  };
  const rectSrcV2 = publishComponentElement({
    ...emptyDoc(),
    nodes: [{ id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [35, 15], sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] } }],
    nextId: 1,
  }, { id: 'pub_rect', name: 'Rect', kind: 'sketch', targetRef: 'n0' }).doc;
  const syncedNamed = updateDerivedSketches(withCustomName, { src: rectSrcV2 });
  assert.equal(syncedNamed.changed, true);
  assert.equal((syncedNamed.doc.nodes[namedDerived.nodeIndex] as { name?: string }).name, 'Custom Enclosure Outline');

  // 5. `listPublishedElements` validates `targetExists` against real child/external owner doc (not hardcoded `true`)
  const rootDanglingAsm: StudioDoc = {
    ...emptyDoc(),
    publishedElements: [
      { id: 'pub_dangling', name: 'Deleted Child Sketch', kind: 'sketch', sourcePart: 'p1', sourceRef: 'n99_deleted' },
      { id: 'pub_valid', name: 'Valid Child Sketch', kind: 'sketch', sourcePart: 'p1', sourceRef: 'n0' },
    ],
    instances: [
      { id: 'p1', name: 'ChildPart', position: [0, 0, 0], rotation: [0, 0, 0], doc: rectSrc },
    ],
  };
  const browserEntries = listPublishedElements(rootDanglingAsm);
  const dangling = browserEntries.find(e => e.element.id === 'pub_dangling');
  const valid = browserEntries.find(e => e.element.id === 'pub_valid');
  assert.ok(dangling && dangling.targetExists === false, 'root-declared entry pointing to missing child node must report targetExists: false');
  assert.ok(valid && valid.targetExists === true, 'root-declared entry pointing to existing child node must report targetExists: true');
});

test('#4040 QA hardening: targetPlane/targetPlaneRef conflict, externalSources target refusal, FORBIDDEN_KEYS guards & malformed derivedLink frameIsolation catch', () => {
  const pcb = makePcbDoc();

  // 1. Passing BOTH targetPlane and targetPlaneRef must be refused with VALUE (no create/sync precedence inversion)
  const targetWithPlane: StudioDoc = {
    ...emptyDoc(),
    parameters: { Z: 15 },
    nodes: [
      {
        id: 'n0',
        kind: 'offset-plane',
        source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
        offset: { parameter: 'Z' },
      },
    ],
    nextId: 1,
  };
  assert.throws(
    () => deriveSketchFromPublished({
      targetDoc: targetWithPlane,
      sourceComponentId: 'pcb',
      sourceDoc: pcb,
      publishedId: 'pub_pcb_mounts',
      targetPlane: { origin: [0, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      targetPlaneRef: 0,
    }),
    (e: unknown) => e instanceof BarocssError && e.code === 'VALUE',
    'simultaneous targetPlane and targetPlaneRef must refuse with VALUE',
  );

  // Confirm single targetPlaneRef still works cleanly with immediate up-to-date inspection
  const refDerived = deriveSketchFromPublished({
    targetDoc: targetWithPlane,
    sourceComponentId: 'pcb',
    sourceDoc: pcb,
    publishedId: 'pub_pcb_mounts',
    targetPlaneRef: 0,
  });
  const refInsp = inspectDerivedSketchLinks(refDerived.doc, { pcb });
  assert.equal(refInsp[0]?.status, 'up-to-date');

  // 2. deriveSketchInAssembly must refuse targeting an externalSources ID (never silently drop the derived sketch!)
  const asmWithInternal: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'p1', name: 'Enclosure', position: [0, 0, 0], rotation: [0, 0, 0], doc: makeEnclosurePlateDoc(100, 80, 6) },
    ],
  };
  assert.throws(
    () => deriveSketchInAssembly(asmWithInternal, {
      sourceComponentId: 'ext_pcb',
      publishedId: 'pub_pcb_mounts',
      targetComponentId: 'ext_target',
      externalSources: { ext_pcb: pcb, ext_target: makeEnclosurePlateDoc(90, 70, 5) },
    }),
    (e: unknown) => e instanceof BarocssError && e.code === 'NO_PART',
    'deriveSketchInAssembly must refuse externalSources ID as targetComponentId',
  );
  // Prototype property names on targetComponentId or sourceComponentId must also be refused
  assert.throws(
    () => deriveSketchInAssembly(asmWithInternal, {
      sourceComponentId: 'ext_pcb',
      publishedId: 'pub_pcb_mounts',
      targetComponentId: 'toString',
      externalSources: { ext_pcb: pcb },
    }),
    (e: unknown) => e instanceof BarocssError && e.code === 'NO_PART',
  );

  // 3. FORBIDDEN_KEYS in sourceParameterOverrides & externalSources are blocked
  for (const badKey of ['__proto__', 'constructor', 'prototype'] as const) {
    const overrides = Object.defineProperty({}, badKey, { value: 42, enumerable: true }) as Record<string, number>;
    assert.throws(
      () => deriveSketchFromPublished({
        targetDoc: emptyDoc(),
        sourceComponentId: 'pcb',
        sourceDoc: pcb,
        publishedId: 'pub_pcb_mounts',
        sourceParameterOverrides: overrides,
      }),
      (e: unknown) => e instanceof BarocssError && e.code === 'VALUE',
      `forbidden override key "${badKey}" must be refused with VALUE`,
    );
  }
  const pollutedExternal = Object.defineProperty({ ext_pcb: pcb }, 'constructor', { value: pcb, enumerable: true }) as Record<string, StudioDoc>;
  assert.throws(
    () => deriveSketchInAssembly(asmWithInternal, {
      sourceComponentId: 'constructor',
      publishedId: 'pub_pcb_mounts',
      targetComponentId: 'p1',
      externalSources: pollutedExternal,
    }),
    (e: unknown) => e instanceof BarocssError && e.code === 'DERIVED_SKETCH_MISSING_SOURCE',
    'FORBIDDEN_KEYS in externalSources must be ignored by buildAssemblyComponentMap',
  );

  // 4. validatePartFrameIsolation must catch empty/whitespace/non-string derivedLink.sourceComponentId (no bypass!)
  for (const badSourceId of ['', '   ', 123, null, undefined] as unknown[]) {
    const malformedDoc: StudioDoc = {
      ...emptyDoc(),
      frameIsolation: 'local-only',
      nodes: [
        {
          id: 'n0',
          kind: 'sketch',
          profile: 'rectangle',
          min: [0, 0],
          max: [10, 10],
          derivedLink: {
            version: 1,
            sourceComponentId: badSourceId as string,
            publishedId: 'pub_x',
            sourceFeatureId: 'n0',
            sourceFingerprint: 'fp',
            transformMode: 'occurrence',
            entityIdMap: {},
            readOnly: true,
          },
        },
      ],
    };
    const findings = validatePartFrameIsolation(malformedDoc, { partId: 'p1', siblingPartIds: ['p2'] });
    assert.ok(
      findings.some(f => f.code === 'PART_ISOLATED_EXTERNAL_REF'),
      `malformed derivedLink.sourceComponentId=${JSON.stringify(badSourceId)} must emit PART_ISOLATED_EXTERNAL_REF`,
    );
  }
});

test('#4089 regression: external sourceOccurrence persists across updateAssemblyDerivedSketches, and root base self-published sketch passes frame isolation & placedBase', async () => {
  // 1. External source + non-identity sourceOccurrence persists on derivedLink and remains invariant on updateAssemblyDerivedSketches
  const extSource = makePcbDoc();
  const housing = makeEnclosurePlateDoc(120, 100, 8);
  const housingAdd = addPart(emptyDoc(), { name: 'Housing', doc: housing, position: [10, 5, 0], rotation: [0, 0, 0], grounded: true });
  const baseAsm = housingAdd.doc;
  const housingId = housingAdd.id;
  const extSources = { ext_master: extSource };
  const extPose = { position: [50, 0, 10] as [number, number, number], rotation: [0, 0, 90] as [number, number, number] };

  const derived = deriveSketchInAssembly(baseAsm, {
    sourceComponentId: 'ext_master',
    publishedId: 'pub_pcb_mounts',
    targetComponentId: housingId,
    externalSources: extSources,
    sourceOccurrence: extPose,
  });
  assert.deepEqual(derived.derivedLink.sourceOccurrence, extPose, 'external sourceOccurrence must be persisted on derivedLink');

  const housingBefore = derived.doc.instances!.find(i => i.id === housingId)!.doc;
  const sketchBefore = housingBefore.nodes[derived.nodeIndex] as SketchNode;
  assert.ok(sketchBefore.plane, 'derived sketch must have transformed 3D plane');

  const synced = updateAssemblyDerivedSketches(derived.doc, extSources);
  assert.equal(synced.ok, true, JSON.stringify(synced.diagnostics));
  assert.deepEqual(synced.changedComponents, [], 'updateAssemblyDerivedSketches must not drift external sourceOccurrence back to origin');

  const housingAfter = synced.doc.instances!.find(i => i.id === housingId)!.doc;
  const sketchAfter = housingAfter.nodes[derived.nodeIndex] as SketchNode;
  assert.ok(sketchAfter.plane);
  for (let k = 0; k < 3; k++) {
    assert.ok(
      Math.abs(sketchAfter.plane!.origin[k] - sketchBefore.plane!.origin[k]) <= 1e-9,
      `plane.origin[${k}] drifted from ${sketchBefore.plane!.origin[k]} to ${sketchAfter.plane!.origin[k]}`,
    );
    assert.ok(
      Math.abs(sketchAfter.plane!.xAxis[k] - sketchBefore.plane!.xAxis[k]) <= 1e-9,
      `plane.xAxis[${k}] drifted from ${sketchBefore.plane!.xAxis[k]} to ${sketchAfter.plane!.xAxis[k]}`,
    );
  }

  // Survives Safe Save -> readStudioFile round-trip
  const saved = encodeStudioFile(synced.doc);
  const reloaded = await readStudioFile(saved);
  assert.ok('doc' in reloaded, JSON.stringify(reloaded));
  const syncedAfterReload = updateAssemblyDerivedSketches(reloaded.doc, extSources);
  assert.deepEqual(syncedAfterReload.changedComponents, [], 'persisted sourceOccurrence must survive .bcad round-trip');

  // 2. Root document publishComponentElement (sourcePart: 'self') -> child deriveSketchInAssembly(sourceComponentId: 'base')
  // passes validateDocumentFrameIsolation with 0 findings AND placedBase evaluates cleanly!
  let rootAsm: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      {
        id: 'n0',
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [40, 20],
        sideTags: { outer: ['e0', 'e1', 'e2', 'e3'] },
      },
    ],
    nextId: 1,
  };
  rootAsm = publishComponentElement(rootAsm, {
    id: 'pub_root_master',
    name: 'Root Master Sketch',
    kind: 'sketch',
    targetRef: 'n0',
  }).doc;
  assert.equal(rootAsm.publishedElements?.[0]?.sourcePart, 'self');

  const rootHousingAdd = addPart(rootAsm, {
    name: 'Housing',
    doc: { ...makeEnclosurePlateDoc(80, 60, 6), frameIsolation: 'local-only' },
    position: [0, 0, 10],
    rotation: [0, 0, 0],
    grounded: true,
    frameIsolation: 'local-only',
  });
  rootAsm = rootHousingAdd.doc;
  const rootDerived = deriveSketchInAssembly(rootAsm, {
    sourceComponentId: 'base',
    publishedId: 'pub_root_master',
    targetComponentId: rootHousingAdd.id,
  });

  const isolationFindings = validateDocumentFrameIsolation(rootDerived.doc);
  assert.deepEqual(isolationFindings, [], `root base published sketch must pass frame isolation with 0 findings, got: ${JSON.stringify(isolationFindings)}`);

  const housingInst = rootDerived.doc.instances!.find(i => i.id === rootHousingAdd.id)!;
  const placed = placedBase(housingInst, rootDerived.doc);
  assert.ok(placed.nodes.length >= housingInst.doc.nodes.length, 'placedBase must evaluate cleanly without frame isolation refusal');
});

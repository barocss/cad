import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cylinderPart,
  emptyDoc,
  rectanglePart,
  withNode,
  type StudioDoc,
} from '../src/engine/doc';
import {
  addAssemblyCut,
  addMate,
  addPart,
  captureAssemblyMateTopoKeysV2,
  editAssemblyCut,
  rematchAssemblyMatesV2,
  tablesFor,
} from '../src/assembly';

function plateWithHole(w: number, d: number, h: number, hx: number, hy: number, r: number): StudioDoc {
  let doc = rectanglePart(w, d, h);
  const sIdx = doc.nodes.length;
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [hx, hy],
    radius: r,
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  const eIdx = doc.nodes.length;
  doc = withNode(doc, { kind: 'extrude', sketch: sIdx, height: h });
  doc = withNode(doc, {
    kind: 'difference',
    parent: { node: 1, side: 'solid' },
    tool: { node: eIdx, side: 'solid' },
  });
  return doc;
}

function plateWithFilletAndHole(w: number, d: number, h: number, hx: number, hy: number, r: number): StudioDoc {
  let doc = plateWithHole(w, d, h, hx, hy, r);
  const diffNode = doc.nodes.length - 1;
  doc = withNode(doc, {
    kind: 'fillet',
    parent: { node: diffNode, side: 'solid' },
    edges: ['n1.side0|n1.side3'],
    radius: 2,
  });
  return doc;
}

test('#4414 Assembly Cut promotes deterministic TopoKey to mate surface and tracks cut edits', () => {
  let doc = rectanglePart(60, 60, 10); // base plate z: 0..10
  const addedPlate = addPart(doc, {
    name: 'Upper Plate',
    doc: rectanglePart(60, 60, 12),
    position: [0, 0, 10],
    grounded: true,
  });
  doc = addedPlate.doc;
  const plateId = addedPlate.id;

  // Create through circular Assembly Cut across `plateId` at world [22, 18, 22]
  const cutRes = addAssemblyCut(doc, {
    name: 'Dowel Bore',
    profile: { kind: 'circle', radius: 5 },
    at: [22, 18, 22],
    dir: [0, 0, -1],
    depth: 'through',
    targets: [plateId],
  });
  doc = cutRes.doc;
  assert.equal(cutRes.id, 'cut1');

  // Verify promoted `assembly-cut:cut1.side0` face is exposed on `tablesFor(doc)(plateId)`
  const plateFaces = tablesFor(doc)(plateId);
  assert.ok(plateFaces, 'plate face table exists');
  const cutSide = plateFaces['assembly-cut:cut1.side0'];
  assert.ok(cutSide && cutSide.kind === 'cylinder', 'promoted assembly-cut cylinder face exists');
  assert.equal(cutSide.radius, 5);
  assert.equal(cutSide.outer, false);

  // Add dowel pin and mate directly to promoted `assembly-cut:cut1.side0` + plate top face
  const addedPin = addPart(doc, {
    name: 'Dowel Pin',
    doc: cylinderPart(5, 24),
    position: [0, 0, 0],
  });
  doc = addedPin.doc;
  const pinId = addedPin.id;

  doc = addMate(doc, {
    kind: 'concentric',
    a: { part: plateId, face: 'assembly-cut:cut1.side0' },
    b: { part: pinId, face: 'n1.side0' },
  }).doc;
  const seated = addMate(doc, {
    kind: 'coincident',
    a: { part: plateId, face: 'n1.top' },
    b: { part: pinId, face: 'n1.bottom' },
    flip: false,
  });
  doc = seated.doc;
  assert.equal(seated.problems.length, 0);

  const pinPlaced = doc.instances!.find(i => i.id === pinId)!;
  assert.ok(Math.abs(pinPlaced.position[0] - 22) < 1e-6);
  assert.ok(Math.abs(pinPlaced.position[1] - 18) < 1e-6);

  // Move the Assembly Cut to [34, 26, 22] and verify the mated pin follows automatically
  const movedCut = editAssemblyCut(doc, {
    id: 'cut1',
    at: [34, 26, 22],
  });
  assert.equal(movedCut.problems.length, 0);
  const pinAfterMove = movedCut.doc.instances!.find(i => i.id === pinId)!;
  assert.ok(Math.abs(pinAfterMove.position[0] - 34) < 1e-6, `pin X=${pinAfterMove.position[0]}`);
  assert.ok(Math.abs(pinAfterMove.position[1] - 26) < 1e-6, `pin Y=${pinAfterMove.position[1]}`);
});

test('#4414 20-mate 10-part dimension, fillet, and hole mutation benchmark achieves >= 95% retention', () => {
  // Base mounting plate (`base`) + 9 placed parts = 10-part assembly with 20 active mates:
  //   - 4 sub-brackets (2 planar mates each to base = 8 mates, plus base holes)
  //   - 5 pins/spacers/covers mated across brackets with 12 concentric + coincident/distance mates = 20 mates total.
  let doc = rectanglePart(160, 120, 12);

  const bracketCoords: [number, number][] = [
    [20, 15],
    [90, 15],
    [20, 70],
    [90, 70],
  ];
  const bracketIds: string[] = [];
  for (let i = 0; i < 4; i++) {
    const [bx, by] = bracketCoords[i];
    const br = addPart(doc, {
      name: `Bracket ${i + 1}`,
      doc: plateWithHole(45, 35, 10, 22, 17, 4),
      position: [bx, by, 12],
    });
    doc = br.doc;
    bracketIds.push(br.id);

    // 2 mates per bracket (8 total): z seating + x offset
    doc = addMate(doc, {
      kind: 'coincident',
      a: { part: 'base', face: 'n1.top' },
      b: { part: br.id, face: 'n1.bottom' },
    }).doc;
    doc = addMate(doc, {
      kind: 'distance',
      a: { part: 'base', face: 'n1.side3' },
      b: { part: br.id, face: 'n1.side3' },
      distance: bx,
      flip: true,
    }).doc;
  }

  // Add an Assembly Cut bore on Bracket 4 at its actual solved pose to test Stage 2 native-node -> promoted assembly-cut evolution
  const b4SolvedPos = doc.instances!.find(i => i.id === bracketIds[3])!.position;
  doc = addAssemblyCut(doc, {
    profile: { kind: 'circle', radius: 3.5 },
    at: [b4SolvedPos[0] + 36, b4SolvedPos[1] + 17, b4SolvedPos[2] + 12],
    dir: [0, 0, -1],
    depth: 'through',
    targets: [bracketIds[3]],
  }).doc;

  // 4 pins into the 4 brackets (2 mates each = 8 mates -> running total 16 mates)
  const pinIds: string[] = [];
  for (let i = 0; i < 4; i++) {
    const pin = addPart(doc, {
      name: `Pin ${i + 1}`,
      doc: cylinderPart(4, 22),
      position: [bracketCoords[i][0] + 22, bracketCoords[i][1] + 17, 22],
    });
    doc = pin.doc;
    pinIds.push(pin.id);
    doc = addMate(doc, {
      kind: 'concentric',
      a: { part: bracketIds[i], face: 'n3.side0' },
      b: { part: pin.id, face: 'n1.side0' },
    }).doc;
    doc = addMate(doc, {
      kind: 'coincident',
      a: { part: bracketIds[i], face: 'n1.top' },
      b: { part: pin.id, face: 'n1.bottom' },
    }).doc;
  }

  // Part 10 (5th placed follower = 9th instance + base = 10 parts): Sensor Cap on Bracket 4's Assembly Cut bore
  // Reference the raw node face `n5.side` before Bracket 4 grows extra features, plus a top distance mate,
  // plus 2 alignment mates on Bracket 1 & 2 -> total 20 mates across 10 parts.
  const b4TableBefore = tablesFor(doc)(bracketIds[3])!;
  const rawCutKey = Object.keys(b4TableBefore).find(
    k => !k.startsWith('assembly-cut:') && b4TableBefore[k].kind === 'cylinder' && k !== 'n3.side0',
  )!;
  assert.ok(rawCutKey, 'found raw assembly cut cylinder face key');

  const sensor = addPart(doc, {
    name: 'Sensor Post',
    doc: cylinderPart(3.5, 18),
    position: [126, 87, 22],
  });
  doc = sensor.doc;
  doc = addMate(doc, {
    kind: 'concentric',
    a: { part: bracketIds[3], face: rawCutKey },
    b: { part: sensor.id, face: 'n1.side0' },
  }).doc;
  doc = addMate(doc, {
    kind: 'distance',
    a: { part: bracketIds[3], face: 'n1.top' },
    b: { part: sensor.id, face: 'n1.bottom' },
    distance: 2,
  }).doc;

  // Add front-alignment distance mates on Bracket 1 and Bracket 2 to reach 20 mates across 10 parts
  doc = addMate(doc, {
    kind: 'distance',
    a: { part: 'base', face: 'n1.side0' },
    b: { part: bracketIds[0], face: 'n1.side0' },
    distance: 15,
    flip: true,
  }).doc;
  const lastMate = addMate(doc, {
    kind: 'distance',
    a: { part: 'base', face: 'n1.side0' },
    b: { part: bracketIds[1], face: 'n1.side0' },
    distance: 15,
    flip: true,
  });
  doc = lastMate.doc;

  assert.equal(1 + (doc.instances?.length ?? 0), 10, '10-part assembly (base + 9 instances)');
  assert.equal(doc.mates?.length, 20, '20 active mates');
  assert.equal(lastMate.problems.length, 0);

  const beforeDoc = doc;
  const priorTopoKeys = captureAssemblyMateTopoKeysV2(beforeDoc);

  // Mutate dimensions, add fillets, and shift/resize holes across base and all 4 brackets
  const afterDoc: StudioDoc = {
    ...rectanglePart(170, 128, 14),
    instances: beforeDoc.instances!.map(inst => {
      if (inst.id === bracketIds[0]) {
        return { ...inst, doc: plateWithFilletAndHole(48, 36, 12, 23, 18, 4.1) };
      }
      if (inst.id === bracketIds[1]) {
        return { ...inst, doc: plateWithFilletAndHole(46, 38, 11, 22.5, 17.5, 4.0) };
      }
      if (inst.id === bracketIds[2]) {
        return { ...inst, doc: plateWithHole(50, 35, 12, 24, 17, 4.0) };
      }
      if (inst.id === bracketIds[3]) {
        // Adding fillet shifts Assembly Cut node index (`rawCutKey` moves, exercising Stage 2/3 rematching!)
        return { ...inst, doc: plateWithFilletAndHole(48, 38, 11, 22, 17, 4.0) };
      }
      return inst;
    }),
    mates: beforeDoc.mates,
    assemblyCuts: beforeDoc.assemblyCuts,
  };

  const rematched = rematchAssemblyMatesV2(beforeDoc, afterDoc, { priorTopoKeys });
  assert.equal(rematched.totalReferences, 40);
  assert.ok(
    rematched.retentionRate >= 0.95,
    `Expected >= 95% retention, got ${(rematched.retentionRate * 100).toFixed(1)}% (broken=${rematched.brokenCount})`,
  );
  assert.equal(rematched.solveProblems.length, 0);
});

test('#4414 broken mate reference emits ASM_TNP_BROKEN_REFERENCE with Top-3 confidence-ranked candidates', () => {
  // Plate with 3 distinct inner holes far apart; mate references a 4th hole that gets deleted
  let plate4 = rectanglePart(100, 60, 10);
  const centers: [number, number, number][] = [
    [15, 20, 3],
    [50, 20, 6],
    [85, 20, 8],
    [50, 48, 4], // hole #4 (to be deleted)
  ];
  let parentNode = 1;
  let fourthCylFace = '';
  for (let i = 0; i < centers.length; i++) {
    const [cx, cy, r] = centers[i];
    const sIdx = plate4.nodes.length;
    plate4 = withNode(plate4, {
      kind: 'sketch',
      profile: 'circle',
      center: [cx, cy],
      radius: r,
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    const eIdx = plate4.nodes.length;
    plate4 = withNode(plate4, { kind: 'extrude', sketch: sIdx, height: 10 });
    const diffIdx = plate4.nodes.length;
    plate4 = withNode(plate4, {
      kind: 'difference',
      parent: { node: parentNode, side: 'solid' },
      tool: { node: eIdx, side: 'solid' },
    });
    parentNode = diffIdx;
    if (i === 3) fourthCylFace = `n${eIdx}.side0`;
  }

  let beforeDoc = emptyDoc();
  const pPlate = addPart(beforeDoc, { name: 'Housing', doc: plate4, grounded: true });
  beforeDoc = pPlate.doc;
  const plateTbl = tablesFor(beforeDoc)(pPlate.id)!;
  const holeKeys = Object.keys(plateTbl).filter(k => plateTbl[k].kind === 'cylinder');
  assert.equal(holeKeys.length, 4);
  const deletedHoleKey = holeKeys.find(k => {
    const f = plateTbl[k];
    return f.kind === 'cylinder' && Math.abs(f.radius - 4) < 1e-6;
  }) ?? fourthCylFace;

  const pPin = addPart(beforeDoc, { name: 'Pin', doc: cylinderPart(4, 15), position: [50, 48, 0] });
  beforeDoc = pPin.doc;
  beforeDoc = addMate(beforeDoc, {
    kind: 'concentric',
    a: { part: pPlate.id, face: deletedHoleKey },
    b: { part: pPin.id, face: 'n1.side0' },
  }).doc;

  // Rebuild Housing with only the first 3 holes (deleting the 4th hole) and strict minConfidence=0.85
  let plate3 = rectanglePart(100, 60, 10);
  parentNode = 1;
  for (let i = 0; i < 3; i++) {
    const [cx, cy, r] = centers[i];
    const sIdx = plate3.nodes.length;
    plate3 = withNode(plate3, {
      kind: 'sketch',
      profile: 'circle',
      center: [cx, cy],
      radius: r,
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    const eIdx = plate3.nodes.length;
    plate3 = withNode(plate3, { kind: 'extrude', sketch: sIdx, height: 10 });
    const diffIdx = plate3.nodes.length;
    plate3 = withNode(plate3, {
      kind: 'difference',
      parent: { node: parentNode, side: 'solid' },
      tool: { node: eIdx, side: 'solid' },
    });
    parentNode = diffIdx;
  }

  const afterDoc: StudioDoc = {
    ...beforeDoc,
    instances: beforeDoc.instances!.map(inst =>
      inst.id === pPlate.id ? { ...inst, doc: plate3 } : inst,
    ),
  };

  const res = rematchAssemblyMatesV2(beforeDoc, afterDoc, { minConfidence: 0.85 });
  assert.equal(res.brokenDiagnostics.length, 1);
  const diag = res.brokenDiagnostics[0];
  assert.equal(diag.code, 'ASM_TNP_BROKEN_REFERENCE');
  assert.equal(diag.brokenFaceKey, deletedHoleKey);
  assert.equal(diag.topCandidates.length, 3, 'returns Top-3 candidate faces');
  assert.ok(diag.topCandidates[0].confidence >= diag.topCandidates[1].confidence);
  assert.ok(diag.topCandidates[1].confidence >= diag.topCandidates[2].confidence);
  assert.ok(diag.topCandidates[0].confidence > 0 && diag.topCandidates[0].confidence < 0.85);
});

test('#5267: Stage 1 & Stage 2 TNP mate rematch refuse deleted-face distant impostors instead of hijacking onto shifted slots or 990mm planes', () => {
  // Case A: Deleted planar face at z=10mm; only remaining parallel plane is at z=1000mm (990mm away).
  // Stage 2 digest match must NOT inflate confidence to 0.86; must emit ASM_TNP_BROKEN_REFERENCE.
  let beforePlane = rectanglePart(40, 40, 10);
  const blockA = addPart(beforePlane, { name: 'Block', doc: rectanglePart(40, 40, 10), position: [0, 0, 0] });
  beforePlane = blockA.doc;
  const cap = addPart(beforePlane, { name: 'Cap', doc: rectanglePart(20, 20, 5), position: [0, 0, 10] });
  beforePlane = cap.doc;
  beforePlane = addMate(beforePlane, {
    kind: 'coincident',
    a: { part: blockA.id, face: 'n1.top' },
    b: { part: cap.id, face: 'n1.bottom' },
  }).doc;

  // Replace Block with a distant box at z=990..1000 (same positional key n1.top and identical +Z normal digest, 990mm away!)
  let farBox = emptyDoc();
  farBox = withNode(farBox, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [40, 40],
    plane: { origin: [0, 0, 990], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  farBox = withNode(farBox, { kind: 'extrude', sketch: 0, height: 10 });
  const afterPlane: StudioDoc = {
    ...beforePlane,
    instances: beforePlane.instances!.map(i => (i.id === blockA.id ? { ...i, doc: farBox } : i)),
  };
  const planeRes = rematchAssemblyMatesV2(beforePlane, afterPlane);
  assert.equal(planeRes.brokenDiagnostics.length, 1, '990mm distant plane must be reported broken, not hijacked');
  assert.equal(planeRes.brokenDiagnostics[0].code, 'ASM_TNP_BROKEN_REFERENCE');
  assert.ok(
    planeRes.brokenDiagnostics[0].topCandidates[0].confidence < 0.2,
    `expected decayed confidence < 0.2, got ${planeRes.brokenDiagnostics[0].topCandidates[0].confidence}`,
  );

  // Case B: Deleted cylindrical bore at X=20mm; second bore at X=220mm shifts down into deleted bore's positional n<idx> slot (200mm away).
  // Stage 1 must NOT report status='preserved', confidence=1.0!
  let twoBorePlate = plateWithHole(260, 60, 10, 20, 30, 5);
  const s2 = twoBorePlate.nodes.length;
  twoBorePlate = withNode(twoBorePlate, {
    kind: 'sketch',
    profile: 'circle',
    center: [220, 30],
    radius: 5,
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  const e2 = twoBorePlate.nodes.length;
  twoBorePlate = withNode(twoBorePlate, { kind: 'extrude', sketch: s2, height: 10 });
  twoBorePlate = withNode(twoBorePlate, {
    kind: 'difference',
    parent: { node: 4, side: 'solid' },
    tool: { node: e2, side: 'solid' },
  });

  let beforeBore = rectanglePart(260, 60, 10);
  const bp = addPart(beforeBore, { name: 'Plate', doc: twoBorePlate, position: [0, 0, 10] });
  beforeBore = bp.doc;
  const pin = addPart(beforeBore, { name: 'Pin', doc: cylinderPart(5, 16), position: [20, 30, 10] });
  beforeBore = pin.doc;
  beforeBore = addMate(beforeBore, {
    kind: 'concentric',
    a: { part: bp.id, face: 'n3.side0' },
    b: { part: pin.id, face: 'n1.side0' },
  }).doc;

  // Delete the first bore (X=20) so the second bore (X=220) shifts into n3.side0!
  const shiftedPlate = plateWithHole(260, 60, 10, 220, 30, 5);
  const afterBore: StudioDoc = {
    ...beforeBore,
    instances: beforeBore.instances!.map(i => (i.id === bp.id ? { ...i, doc: shiftedPlate } : i)),
  };
  const boreRes = rematchAssemblyMatesV2(beforeBore, afterBore);
  assert.equal(boreRes.brokenDiagnostics.length, 1, 'shifted positional n3.side0 200mm away must emit ASM_TNP_BROKEN_REFERENCE');
  assert.equal(boreRes.brokenDiagnostics[0].code, 'ASM_TNP_BROKEN_REFERENCE');
  assert.ok(boreRes.brokenDiagnostics[0].topCandidates[0].confidence < 0.2);
});

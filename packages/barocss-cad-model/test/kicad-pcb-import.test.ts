import test from 'node:test';
import assert from 'node:assert/strict';
import { brepFromPrismatic, exportStep, prismaticFromProfile } from '@barocss/cad';
import {
  emptyDoc,
  readStudioDoc,
  withIds,
  type PartInstance,
  type StudioDoc,
} from '../src/doc';
import { evaluateDoc, evaluatePart } from '../src/engine/evaluate';
import { cylinderPart } from '../src/doc/graph';
import { addMate, solveDoc } from '../src/assembly';
import {
  importKicadPcbDocument,
  importKicadPcbDocumentAsync,
  kicadPcbLayerOverlays,
  reloadKicadPcbDocument,
  reloadKicadPcbInstance,
  setKicadPcbLayerVisibility,
  setKicadPcbXRay,
  tableOf,
  updateKicadPcbDrills,
} from '../src/assembly';
import { holesOf } from '../src/analysis/alignment';

function makeFixturePcb({
  width = 60,
  height = 40,
  thickness = 1.6,
  revision = '2.1',
  mh1ShiftX = 0,
  mh1ShiftY = 0,
  includeExtraConnector = false,
  includeRes = true,
  extraVias = 0,
} = {}) {
  const x0 = 100, y0 = 100;
  const x1 = x0 + width, y1 = y0 + height;

  const extraViaStr = Array.from({ length: extraVias }, (_, idx) => {
    const col = idx % 10;
    const row = Math.floor(idx / 10);
    return `  (via (at ${x0 + 12 + col * 2.5} ${y0 + 12 + row * 2.5}) (size 0.8) (drill 0.35) (layers "F.Cu" "B.Cu") (net 1))`;
  }).join('\n');

  return `(kicad_pcb (version 20240108) (generator "pcbnew")
  (general (thickness ${thickness}))
  (title_block
    (title "Enclosure Carrier")
    (date "2026-12-02")
    (rev "${revision}")
    (company "BaroCSS")
  )
  (layers
    (0 "F.Cu" signal)
    (1 "In1.Cu" power)
    (2 "In2.Cu" signal)
    (31 "B.Cu" signal)
    (37 "F.Silkscreen" user "F.SilkS")
    (38 "B.Mask" user)
    (39 "F.Mask" user)
    (44 "Edge.Cuts" user)
    (47 "F.CrtYd" user)
    (49 "F.Fab" user)
  )
  (net 0 "")
  (net 1 "GND")
  (net 2 "+3V3")

  (gr_rect (start ${x0} ${y0}) (end ${x1} ${y1}) (layer "Edge.Cuts") (width 0.12))
  (gr_rect (start ${x0 + 46} ${y0 + 16}) (end ${x0 + 52} ${y0 + 24}) (layer "Edge.Cuts") (width 0.12))
  (gr_text "REV \${REVISION} \${TITLE}" (at ${x0 + 30} ${y0 + 5} 0) (layer "F.SilkS") (effects (font (size 1.2 1.2))))

  (footprint "MountingHole:MountingHole_3.2mm_M3" (layer "F.Cu") (at ${x0 + 5 + mh1ShiftX} ${y0 + 5 + mh1ShiftY})
    (property "Reference" "MH1" (at 0 0))
    (property "Value" "M3" (at 0 0))
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )
  (footprint "MountingHole:MountingHole_3.2mm_M3" (layer "F.Cu") (at ${x1 - 5} ${y0 + 5})
    (property "Reference" "MH2" (at 0 0))
    (property "Value" "M3" (at 0 0))
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )

  (footprint "Connector_PinHeader:Castellated_1x02" (layer "F.Cu") (at ${x0} ${y0 + 18})
    (property "Reference" "JC1" (at 1 0))
    (property "Value" "CAST2" (at 1 2))
    (property "castellated" "yes")
    (pad "1" thru_hole oval (at 0 0) (size 1.5 1.8) (drill 1.0) (layers "*.Cu" "*.Mask") (net 1 "GND"))
    (pad "2" thru_hole oval (at 0 2.54) (size 1.5 1.8) (drill 1.0) (layers "*.Cu" "*.Mask") (net 2 "+3V3"))
  )

  (footprint "Package_QFP:LQFP-32" (layer "F.Cu") (at ${x0 + 26} ${y0 + 20})
    (property "Reference" "U1" (at 0 -4))
    (property "Value" "MCU" (at 0 4))
    (fp_rect (start -3.5 -3.5) (end 3.5 3.5) (layer "F.Fab") (width 0.1))
    (pad "1" smd rect (at -4.0 0 0) (size 1.0 0.5) (layers "F.Cu" "F.Mask") (net 2 "+3V3"))
  )
${includeRes ? `
  (footprint "Resistor_SMD:R_0805" (layer "B.Cu") (at ${x0 + 26} ${y0 + 30})
    (property "Reference" "R1" (at 0 0))
    (property "Value" "10k" (at 0 0))
    (fp_rect (start -1.0 -0.6) (end 1.0 0.6) (layer "B.Fab") (width 0.1))
    (pad "1" smd rect (at -0.9 0 0) (size 0.8 1.2) (layers "B.Cu" "B.Mask") (net 1 "GND"))
  )` : ''}
${includeExtraConnector ? `
  (footprint "Connector_JST:JST_PH_2P" (layer "F.Cu") (at ${x0 + 16} ${y0 + 32})
    (property "Reference" "J2" (at 0 -3))
    (property "Value" "PWR_IN" (at 0 3))
    (fp_rect (start -3 -2.5) (end 3 2.5) (layer "F.Fab") (width 0.1))
    (pad "1" thru_hole circle (at -1 0) (size 1.6 1.6) (drill 0.9) (layers "*.Cu" "*.Mask") (net 1 "GND"))
    (pad "2" thru_hole circle (at 1 0) (size 1.6 1.6) (drill 0.9) (layers "*.Cu" "*.Mask") (net 2 "+3V3"))
  )` : ''}

  (segment (start ${x0 + 22} ${y0 + 20}) (end ${x0 + 16} ${y0 + 20}) (width 0.35) (layer "F.Cu") (net 2))
  (segment (start ${x0 + 16} ${y0 + 20}) (end ${x0 + 16} ${y0 + 28}) (width 0.45) (layer "In1.Cu") (net 2))
  (segment (start ${x0 + 16} ${y0 + 28}) (end ${x0 + 28} ${y0 + 28}) (width 0.45) (layer "In2.Cu") (net 1))
  (segment (start ${x0 + 26} ${y0 + 30}) (end ${x0 + 36} ${y0 + 30}) (width 0.35) (layer "B.Cu") (net 1))
  (via (at ${x0 + 16} ${y0 + 20}) (size 0.9) (drill 0.4) (layers "F.Cu" "B.Cu") (net 2))
${extraViaStr}
)`;
}

test('importKicadPcbDocument builds parametric StudioDoc, round-trips .bcad, and supports X-Ray & layers', async () => {
  const src = makeFixturePcb();
  const { doc } = await importKicadPcbDocumentAsync(src, { fileName: 'carrier.kicad_pcb' });
  assert.ok(doc.pcb, 'doc.pcb metadata present');
  assert.equal(doc.pcb.fileName, 'carrier.kicad_pcb');
  assert.equal(doc.pcb.titleBlock.revision, '2.1');
  assert.ok(doc.pcb.holes.some(h => h.refdes === 'MH1' && h.faceName?.includes('hole_MH1_1')));

  const evalRes = evaluatePart(doc, 0);
  assert.equal(evalRes.ok, true, JSON.stringify(!evalRes.ok && evalRes.error));
  assert.equal(evalRes.bodies.length, 1);

  const asmEval = evaluateDoc(doc, 0);
  assert.equal(asmEval.ok, true, JSON.stringify(!asmEval.ok && asmEval.error));

  // Verify `.bcad` save/open persistence preserves doc.pcb cleanly
  const serialized = JSON.stringify(doc);
  const reread = readStudioDoc(serialized);
  assert.ok(!('error' in reread), 'error' in reread ? reread.error : '');
  assert.equal(reread.doc.pcb?.sourceDigest, doc.pcb.sourceDigest);

  // Layer visibility & X-Ray substrate opacity toggle
  const overlaysDefault = kicadPcbLayerOverlays(doc);
  assert.ok(overlaysDefault.some(l => l.name === 'In1.Cu' && l.visible));
  const hiddenIn1 = setKicadPcbLayerVisibility(doc, 'In1.Cu', false);
  assert.ok(!kicadPcbLayerOverlays(hiddenIn1).some(l => l.name === 'In1.Cu'));

  const xrayDoc = setKicadPcbXRay(doc, true);
  assert.equal(xrayDoc.pcb?.xRaySubstrate, true);
  assert.equal(xrayDoc.bodies?.[xrayDoc.pcb!.boardBodyKey]?.opacity, 0.24);
});

test('updateKicadPcbDrills cuts/uncuts >64 overflow via drills seamlessly', () => {
  const src = makeFixturePcb({ extraVias: 75 });
  const { doc } = importKicadPcbDocument(src, { fileName: 'dense.kicad_pcb' });
  const baseEval = evaluatePart(doc, 0);
  assert.equal(baseEval.ok, true);
  const baseVol = baseEval.ok ? baseEval.bodies[0].volume! : 0;

  // Toggle on all 76 vias (> 64 sketch hole cap -> overflow batched sketch + difference nodes!)
  const viaReport = updateKicadPcbDrills(doc, { includeVias: true });
  assert.ok(viaReport.doc.nodes.length > 2, 'Overflow via batch created difference features');
  const viaEval = evaluatePart(viaReport.doc, 0);
  assert.equal(viaEval.ok, true, JSON.stringify(!viaEval.ok && viaEval.error));
  const viaVol = viaEval.ok ? viaEval.bodies[0].volume! : 0;
  assert.ok(viaVol < baseVol - 5, `Expected reduced volume with 76 via drills, base=${baseVol}, via=${viaVol}`);
});

test('reloadKicadPcbDocument preserves enclosure standoffs and snaps mates when mounting holes move and thickness changes', () => {
  const initialSrc = makeFixturePcb({ width: 60, height: 40, thickness: 1.6, revision: '2.1' });
  const { doc: pcbDoc } = importKicadPcbDocument(initialSrc, { fileName: 'carrier.kicad_pcb' });

  // Find persistent mounting hole face name for MH1 & add an external standoff mated concentrically to MH1
  const mh1Hole = pcbDoc.pcb!.holes.find(h => h.refdes === 'MH1');
  assert.ok(mh1Hole?.faceName, 'Expected persistent MH1 faceName');

  const standoffDoc = withIds(cylinderPart(3.0, 8.0));
  const evalStandoff = evaluateDoc(standoffDoc, 0);
  assert.equal(evalStandoff.ok, true);
  const standoffFaces = Object.keys(evalStandoff.ok ? evalStandoff.faceTable ?? {} : {});
  const standoffCylFace = standoffFaces.find(f => evalStandoff.ok && evalStandoff.faceTable?.[f]?.kind === 'cylinder') ?? 'n1.side0';
  const standoffTopFace = standoffFaces.find(f => evalStandoff.ok && evalStandoff.faceTable?.[f]?.kind === 'plane' && f.endsWith('.top')) ?? 'n1.top';
  const standoffInst: PartInstance = {
    id: 'enclosure_standoff_mh1',
    name: 'M3 Enclosure Standoff',
    doc: standoffDoc,
    position: [mh1Hole.centerMM[0], mh1Hole.centerMM[1], -8.0],
    rotation: [0, 0, 0],
  };

  let withStandoff: StudioDoc = {
    ...pcbDoc,
    instances: [...(pcbDoc.instances ?? []), standoffInst],
  };
  withStandoff = addMate(withStandoff, {
    kind: 'concentric',
    a: { part: 'base', face: mh1Hole.faceName },
    b: { part: 'enclosure_standoff_mh1', face: standoffCylFace },
  }).doc;
  withStandoff = addMate(withStandoff, {
    kind: 'coincident',
    a: { part: 'base', face: 'n1.bottom' },
    b: { part: 'enclosure_standoff_mh1', face: standoffTopFace },
  }).doc;

  const beforePos = withStandoff.instances!.find(i => i.id === 'enclosure_standoff_mh1')!.position;

  // Update KiCad PCB: shift MH1 (+5 X, +3 KiCad Y => -3 CAD Y), change thickness 1.6 -> 2.4mm,
  // bump rev 2.1 -> 3.0, add J2, remove R1.
  const updatedSrc = makeFixturePcb({
    width: 60,
    height: 40,
    thickness: 2.4,
    revision: '3.0',
    mh1ShiftX: 5,
    mh1ShiftY: 3,
    includeExtraConnector: true,
    includeRes: false,
  });

  const reload = reloadKicadPcbDocument(withStandoff, updatedSrc);
  assert.equal(reload.changed, true);
  assert.equal(reload.thicknessChanged, true);
  assert.equal(reload.revisionFrom, '2.1');
  assert.equal(reload.revisionTo, '3.0');
  assert.equal(reload.solveProblems.length, 0, JSON.stringify(reload.solveProblems));
  assert.ok(reload.preservedReferences.includes(mh1Hole.faceName), 'MH1 face reference preserved across reload');
  assert.equal(reload.brokenReferences.length, 0);
  assert.ok(reload.components.added.includes('J2'));
  assert.ok(reload.components.removed.includes('R1'));

  // Non-PCB enclosure standoff instance MUST still exist AND have moved (+5, -3) in CAD coordinates!
  const afterStandoff = reload.doc.instances!.find(i => i.id === 'enclosure_standoff_mh1');
  assert.ok(afterStandoff, 'Enclosure standoff preserved');
  assert.ok(Math.abs((afterStandoff.position[0] - beforePos[0]) - 5) < 1e-4, `Expected +5mm X shift, got ${afterStandoff.position[0] - beforePos[0]}`);
  assert.ok(Math.abs((afterStandoff.position[1] - beforePos[1]) - -3) < 1e-4, `Expected -3mm Y shift, got ${afterStandoff.position[1] - beforePos[1]}`);
  assert.equal(reload.doc.pcb?.thicknessMM, 2.4);
});

test('reloadKicadPcbInstance updates placed PCB sub-assembly inside outer enclosure + preserves hole alignment', () => {
  const initialSrc = makeFixturePcb({ width: 60, height: 40, thickness: 1.6, revision: '1.0' });
  const { doc: pcbDoc } = importKicadPcbDocument(initialSrc, { fileName: 'main.kicad_pcb' });
  const mh1 = pcbDoc.pcb!.holes.find(h => h.refdes === 'MH1')!;

  // Enclosure base box with matching standoffs / alignment holes
  const basePlate: StudioDoc = withIds({
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [-35, -25], max: [35, 25] },
      { kind: 'extrude', sketch: 0, height: 2.0, name: 'Enclosure Base' },
      { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [mh1.centerMM[0], mh1.centerMM[1]], radius: 1.6, face: 'n1.top' },
    ],
  });

  const evalBasePlate = evaluateDoc(basePlate, 0);
  assert.equal(evalBasePlate.ok, true, JSON.stringify(!evalBasePlate.ok && evalBasePlate.error));
  const baseFaces = (evalBasePlate.ok ? evalBasePlate.faceTable : undefined) ?? tableOf(basePlate);
  const baseHoleFace = Object.keys(baseFaces).find(name => baseFaces[name].kind === 'cylinder')!;
  assert.ok(baseHoleFace, 'Expected cylinder hole face on base enclosure plate');

  let assemblyDoc: StudioDoc = {
    ...basePlate,
    instances: [{
      id: 'main_pcb',
      name: 'Main PCB',
      doc: pcbDoc,
      position: [0, 0, 5],
      rotation: [0, 0, 0],
    }],
  };
  assemblyDoc = addMate(assemblyDoc, {
    kind: 'concentric',
    a: { part: 'base', face: baseHoleFace },
    b: { part: 'main_pcb', face: mh1.faceName! },
  }).doc;
  assemblyDoc = solveDoc(assemblyDoc).doc;

  const evalBefore = evaluateDoc(assemblyDoc, 0);
  assert.equal(evalBefore.ok, true, `evalBefore failed: ${JSON.stringify(!evalBefore.ok && evalBefore.error)}`);
  const pcbHolesBefore = holesOf(assemblyDoc, 'main_pcb');
  assert.ok(Array.isArray(pcbHolesBefore), `Expected holes array, got: ${String(pcbHolesBefore)}`);
  assert.ok(
    pcbHolesBefore.some(h => Math.hypot(h.point[0] - mh1.centerMM[0], h.point[1] - mh1.centerMM[1]) < 0.2),
    `Expected hole near ${JSON.stringify(mh1.centerMM)}, got ${JSON.stringify(pcbHolesBefore)}`,
  );
  const pcbPosBefore = assemblyDoc.instances!.find(i => i.id === 'main_pcb')!.position;

  // Now move MH1 (+4 X) inside main.kicad_pcb and verify reloadKicadPcbInstance shifts main_pcb (-4 X)
  // so MH1 remains coaxial with the stationary enclosure base plate hole!
  const updatedSrc = makeFixturePcb({ width: 60, height: 40, thickness: 2.0, revision: '2.0', mh1ShiftX: 4 });
  const reloadedAsm = reloadKicadPcbInstance(assemblyDoc, 'main_pcb', updatedSrc);
  assert.equal(reloadedAsm.solveProblems.length, 0, `solveProblems: ${JSON.stringify(reloadedAsm.solveProblems)}`);
  assert.ok(reloadedAsm.preservedReferences.includes(mh1.faceName!), `preserved=${JSON.stringify(reloadedAsm.preservedReferences)}, broken=${JSON.stringify(reloadedAsm.brokenReferences)}`);
  const pcbPosAfter = reloadedAsm.assemblyDoc.instances!.find(i => i.id === 'main_pcb')!.position;
  assert.ok(Math.abs((pcbPosAfter[0] - pcbPosBefore[0]) - -4) < 1e-4, `Expected main_pcb X shift -4, got ${pcbPosAfter[0] - pcbPosBefore[0]}`);
  const pcbHolesAfter = holesOf(reloadedAsm.assemblyDoc, 'main_pcb');
  assert.ok(
    Array.isArray(pcbHolesAfter) && pcbHolesAfter.some(h => Math.hypot(h.point[0] - mh1.centerMM[0], h.point[1] - mh1.centerMM[1]) < 0.2),
    `Expected coaxial hole in world coords after reload, got ${JSON.stringify(pcbHolesAfter)}`,
  );
  const evalAfter = evaluateDoc(reloadedAsm.assemblyDoc, 0);
  assert.equal(evalAfter.ok, true, `evalAfter failed: ${JSON.stringify(!evalAfter.ok && evalAfter.error)}`);
});

test('#4145 reloadKicadPcbDocument shifts targetPlaneRef and constructPoint (numeric & object) on downstream nodes when board node count changes', () => {
  // Initial PCB has 1 mounting hole; updated PCB adds a 2nd mounting hole so boardEnd shifts (+1)
  const initialSrc = makeFixturePcb({ width: 60, height: 40, thickness: 1.6, revision: '1.0' });
  const { doc: imported } = importKicadPcbDocument(initialSrc, { fileName: 'shift.kicad_pcb' });
  const oldEnd = imported.nodes.length - 1;
  const planeIdx = oldEnd + 1;
  const skelIdx = oldEnd + 2;
  const skIdx = oldEnd + 3;

  const docWithDownstream: StudioDoc = withIds({
    ...imported,
    nodes: [
      ...imported.nodes,
      {
        kind: 'offset-plane',
        source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
        offset: 12,
      },
      {
        kind: 'skeleton',
        points: [[0, 0, 18], [0, 0, 24]],
        segments: [[0, 1]],
      },
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [-5, -5],
        max: [5, 5],
        planeRef: planeIdx,
        derivedLink: {
          version: 1,
          sourceComponentId: 'sub',
          publishedId: 'pub_0',
          sourceRevision: 'r1',
          targetPlaneRef: planeIdx,
        },
      },
      {
        kind: 'extrude',
        sketch: skIdx,
        fromObject: { constructPoint: skelIdx },
        to: { constructPoint: { node: skelIdx, point: 1 } },
      },
      {
        kind: 'sweep',
        sketch: skIdx,
        path: [{ kind: 'straight', length: 30, branch: { atRatio: 0.5, toward: 'y', childSweepNode: skIdx + 3 } }],
      },
      {
        kind: 'sweep',
        sketch: skIdx,
        path: [{ kind: 'straight', length: 20 }],
        parentBranch: { sweepNode: skIdx + 2, stepIndex: 0, branchId: 'b0' },
      },
    ],
  });

  // Reload with >64 vias included so overflow drill batch adds +3 board nodes (forcing non-zero delta)
  const overflowViaSrc = makeFixturePcb({ width: 60, height: 40, thickness: 1.6, revision: '2.0', extraVias: 70 });
  const reloaded = reloadKicadPcbDocument(docWithDownstream, overflowViaSrc, { drills: { includeVias: true } });
  const delta = reloaded.doc.nodes.length - docWithDownstream.nodes.length;
  assert.ok(delta !== 0, `expected non-zero board node count delta when adding mounting hole, got ${delta}`);

  const shiftedSk = reloaded.doc.nodes[skIdx + delta] as { planeRef?: number; derivedLink?: { targetPlaneRef?: number } };
  assert.equal(shiftedSk.planeRef, planeIdx + delta);
  assert.equal(shiftedSk.derivedLink?.targetPlaneRef, planeIdx + delta);

  const shiftedEx = reloaded.doc.nodes[skIdx + 1 + delta] as {
    fromObject?: { constructPoint?: number };
    to?: { constructPoint?: { node: number; point?: number } };
  };
  assert.equal(shiftedEx.fromObject?.constructPoint, skelIdx + delta);
  assert.deepEqual(shiftedEx.to?.constructPoint, { node: skelIdx + delta, point: 1 });

  // #4153: sweep.path[].branch.childSweepNode and parentBranch.sweepNode also shift by delta
  const shiftedParentSweep = reloaded.doc.nodes[skIdx + 2 + delta] as {
    path: Array<{ branch?: { childSweepNode?: number } }>;
  };
  const shiftedChildSweep = reloaded.doc.nodes[skIdx + 3 + delta] as {
    parentBranch?: { sweepNode?: number };
  };
  assert.equal(shiftedParentSweep.path[0].branch?.childSweepNode, skIdx + 3 + delta);
  assert.equal(shiftedChildSweep.parentBranch?.sweepNode, skIdx + 2 + delta);
});

test('#5298: keepout zones stay off copper layers, STEP/VRML measure real 3D height, and padless RF shield cans are preserved', () => {
  const capBrep = brepFromPrismatic(prismaticFromProfile({
    outer: [
      { kind: 'line', start: [-4, -4] },
      { kind: 'line', start: [4, -4] },
      { kind: 'line', start: [4, 4] },
      { kind: 'line', start: [-4, 4] },
    ],
    height: 16.5,
    from: 0,
  }));
  const capStep = exportStep(capBrep, { name: 'C12_16p5mm' });
  const vrmlBox12 = `#VRML V2.0 utf8
Transform {
  translation 0 0 6.0
  children [
    Shape {
      appearance Appearance { material Material { diffuseColor 0.2 0.2 0.2 } }
      geometry Box { size 4.0 4.0 12.0 }
    }
  ]
}`;
  const pcbSrc = `(kicad_pcb (version 20240108) (generator pcbnew)
  (general (thickness 1.6))
  (layers
    (0 "F.Cu" signal)
    (31 "B.Cu" signal)
    (44 "Edge.Cuts" user)
    (48 "B.Fab" user)
    (49 "F.Fab" user)
  )
  (net 0 "")
  (net 1 "GND")
  (gr_rect (start 0 0) (end 60 40) (stroke (width 0.15) (type solid)) (layer "Edge.Cuts"))
  (zone (net 0) (net_name "") (name "RF_ANTENNA_KEEPOUT") (layers "F&B.Cu")
    (keepout (tracks not_allowed) (vias not_allowed) (pads allowed) (copperpour not_allowed) (footprints not_allowed) (max_height 4.5))
    (polygon (pts (xy 42 5) (xy 56 5) (xy 56 20) (xy 42 20)))
  )
  (footprint "Capacitor_THT:CP_Radial_D8.0mm" (layer "F.Cu") (at 15 20 0)
    (property "Reference" "C12")
    (property "Value" "470uF")
    (property "Height" "16.5")
    (pad "1" thru_hole circle (at -1.75 0) (size 1.6 1.6) (drill 0.8) (layers "*.Cu" "*.Mask") (net 1 "GND"))
    (pad "2" thru_hole rect (at 1.75 0) (size 1.6 1.6) (drill 0.8) (layers "*.Cu" "*.Mask") (net 0 ""))
    (model "C12.step" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))
  )
  (footprint "Inductor_SMD:L_10x10" (layer "F.Cu") (at 30 20 0)
    (property "Reference" "L1")
    (property "Value" "10uH")
    (pad "1" smd rect (at -4 0) (size 2 4) (layers "F.Cu" "F.Mask") (net 1 "GND"))
    (pad "2" smd rect (at 4 0) (size 2 4) (layers "F.Cu" "F.Mask") (net 0 ""))
    (model "L1.wrl" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))
  )
  (footprint "RF_Shielding:Shield_Can_20x15" (layer "F.Cu") (at 20 10 0)
    (property "Reference" "SH1")
    (property "Value" "RF_Shield")
    (property "Height" "8.0")
    (fp_rect (start -10 -7.5) (end 10 7.5) (stroke (width 0.12) (type solid)) (layer "F.Fab"))
  )
  (footprint "Capacitor_SMD:C_1206" (layer "F.Cu") (at 10 30 0)
    (property "Reference" "C99")
    (property "Value" "100uF")
    (property "Height" "5.2mm")
    (pad "1" smd rect (at -1.5 0) (size 1 1.6) (layers "F.Cu") (net 1 "GND"))
    (pad "2" smd rect (at 1.5 0) (size 1 1.6) (layers "F.Cu") (net 0 ""))
  )
)`;

  const { doc, parsed } = importKicadPcbDocument(pcbSrc, {
    fileName: 'rf_board.kicad_pcb',
    externalModels: { 'C12.step': capStep, 'L1.wrl': vrmlBox12 },
  });

  // 1. Keepout zone must NOT pollute F.Cu or B.Cu overlays, and must be preserved in keepout overlay + doc.pcb.keepouts
  const fKeepout = parsed.layers.find(l => l.name === 'F.Keepout');
  const bKeepout = parsed.layers.find(l => l.name === 'B.Keepout');
  assert.ok(fKeepout && fKeepout.kind === 'keepout' && fKeepout.linePositions.length > 0, 'Expected F.Keepout overlay');
  assert.ok(bKeepout && bKeepout.kind === 'keepout' && bKeepout.linePositions.length > 0, 'Expected B.Keepout overlay');
  const fCu = parsed.layers.find(l => l.name === 'F.Cu');
  const bCu = parsed.layers.find(l => l.name === 'B.Cu');
  assert.equal(fCu?.linePositions.length ?? 0, 0, 'Keepout polygon outline must not pollute F.Cu');
  assert.equal(bCu?.linePositions.length ?? 0, 0, 'Keepout polygon outline must not pollute B.Cu');

  assert.equal(parsed.keepouts.length, 1);
  assert.equal(doc.pcb?.keepouts?.length, 1);
  const ko = doc.pcb!.keepouts![0];
  assert.equal(ko.name, 'RF_ANTENNA_KEEPOUT');
  assert.equal(ko.rules.tracks, 'not_allowed');
  assert.equal(ko.rules.footprints, 'not_allowed');
  assert.equal(ko.rules.pads, 'allowed');
  assert.equal(ko.maxHeightMM, 4.5);

  // 2. STEP component C12 must report true 16.5 mm height (not 0.95 mm heuristic)
  const c12 = parsed.components.find(c => c.refdes === 'C12');
  assert.ok(c12, 'Expected C12 component');
  assert.ok(Math.abs(c12.heightMM - 16.5) < 1e-3, `Expected C12 STEP height ~16.5 mm, got ${c12.heightMM}`);

  // 3. VRML component L1 (4.7244094 in * 2.54 mm = 12.0 mm) must report true ~12.0 mm height (not fixed 2.0 mm)
  const l1 = parsed.components.find(c => c.refdes === 'L1');
  assert.ok(l1, 'Expected L1 VRML component');
  assert.ok(Math.abs(l1.heightMM - 12.0) < 0.05, `Expected L1 VRML height ~12.0 mm, got ${l1.heightMM}`);

  // 4. Padless RF shield can SH1 with F.Fab outline + Height="8.0" must be preserved
  const sh1 = parsed.components.find(c => c.refdes === 'SH1');
  assert.ok(sh1, 'Expected padless RF shield can SH1 to be preserved');
  assert.ok(Math.abs(sh1.heightMM - 8.0) < 1e-6, `Expected SH1 height 8.0 mm, got ${sh1.heightMM}`);

  // 5. Parametric fallback C99 must honor declared Height="5.2mm" over capacitor regex default 0.95 mm
  const c99 = parsed.components.find(c => c.refdes === 'C99');
  assert.ok(c99, 'Expected C99 component');
  assert.ok(Math.abs(c99.heightMM - 5.2) < 1e-6, `Expected C99 declared height 5.2 mm, got ${c99.heightMM}`);
});

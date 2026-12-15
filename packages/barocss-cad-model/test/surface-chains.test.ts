import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, brepSurfaceArea, checkBrep } from '@barocss/cad';
import { commandById, type Ctx } from '../src/app/commands';
import { emptyDoc, starterDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, exportStudioStep, partBreps, type BodyResult } from '../src/engine/evaluate';
import { captureSignatures } from '../src/engine/references';

const solid = (node: number) => ({ node, side: 'solid' as const });

function evalStrict(doc: StudioDoc, label: string): { bodies: BodyResult[]; breps: ReturnType<typeof partBreps> } {
  const ev = evaluateDoc(doc, 1);
  assert.equal(ev.ok, true, `${label} evaluateDoc failed: ${ev.ok ? '' : JSON.stringify(ev.error)}`);
  if (!ev.ok) throw new Error('unreachable');
  const breps = partBreps(doc);
  assert.ok(Array.isArray(breps), `${label} partBreps failed: ${Array.isArray(breps) ? '' : JSON.stringify(breps)}`);
  assert.ok(breps.length > 0, `${label} expected >= 1 evaluated B-Rep`);
  for (const entry of breps) {
    const chk = checkBrep(entry.brep, { strict: true });
    assert.deepEqual(chk.issues, [], `${label} (${entry.key}) failed strict checkBrep: ${JSON.stringify(chk.issues)}`);
  }
  return { bodies: ev.bodies, breps };
}

function makeCtx(
  doc: StudioDoc,
  bodies: BodyResult[],
  selection: Partial<Ctx['selection']> = {},
): Ctx {
  return {
    doc,
    bodies,
    selection: {
      bodies: selection.bodies ?? [],
      faces: selection.faces ?? [],
      edges: selection.edges ?? [],
      sketches: selection.sketches ?? [],
    },
  };
}

test('Surface Chain 1: Loft -> Extend -> Trim produces strict-valid trimmed open sheet with reduced area', () => {
  // Ruled 2-section open sheet loft on XY (z=0) -> z=30
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    points: [[-20, 0], [20, 0]],
  });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    points: [[-20, 6], [20, 6]],
    plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  doc = withNode(doc, { kind: 'surface-loft', version: 1, sections: [0, 1] });
  const loftRes = evalStrict(doc, 'Chain 1 loft');
  assert.equal(loftRes.bodies.length, 1);
  assert.equal(loftRes.bodies[0].topology?.kind, 'sheet');
  const loftArea = brepSurfaceArea(loftRes.breps[0].brep);
  assert.ok(loftArea > 1000, `expected loft area > 1000 mm^2, got ${loftArea}`);

  // Pick a top boundary edge (z ≈ 30) and extend the lofted sheet by 10 mm WITH TNP captureSignatures (expect)
  const topEdge = loftRes.bodies[0].mesh.edges.find(
    e => Math.abs((e.a[2] + e.b[2]) * 0.5 - 30) < 0.5 && e.names.length > 0,
  );
  assert.ok(topEdge, 'expected top boundary edge on lofted sheet');

  doc = captureSignatures(withNode(doc, {
    kind: 'extend-surface',
    version: 1,
    parent: solid(2),
    edges: [topEdge.names[0]],
    distance: 10,
    mode: 'linear',
  }), loftRes.bodies);
  const extRes = evalStrict(doc, 'Chain 1 extend');
  assert.equal(extRes.bodies[0].topology?.kind, 'sheet');
  const extArea = brepSurfaceArea(extRes.breps[0].brep);
  assert.ok(extArea > loftArea + 200, `expected extended area (${extArea}) > loft area (${loftArea}) + 200`);

  // Trim the extended sheet with plane X = 0 (keep positive X >= 0) -> area halves cleanly
  doc = withNode(doc, {
    kind: 'trim-surface',
    version: 1,
    parent: solid(3),
    tool: { kind: 'plane', origin: [0, 0, 0], normal: [1, 0, 0] },
    keep: 'positive',
  });
  const trimRes = evalStrict(doc, 'Chain 1 trim');
  assert.equal(trimRes.bodies[0].topology?.kind, 'sheet');
  const trimArea = brepSurfaceArea(trimRes.breps[0].brep);
  assert.ok(
    trimArea > extArea * 0.35 && trimArea < extArea * 0.65,
    `expected trimmed area (~50% of ${extArea}), got ${trimArea}`,
  );
});

test('Surface Chain 2: Loft -> Cap -> Solid AND Loft -> Patch -> Sew -> Solid produce strict watertight solids', () => {
  // 2A. Square-to-circle Surface Loft -> Cap Surface (mode: 'solid') -> watertight solid
  let capDoc = emptyDoc();
  capDoc = withNode(capDoc, { kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] });
  capDoc = withNode(capDoc, {
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: 10,
    plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  capDoc = withNode(capDoc, { kind: 'surface-loft', version: 1, sections: [0, 1] });
  const loftEv = evalStrict(capDoc, 'Chain 2A loft');
  assert.equal(loftEv.bodies[0].topology?.kind, 'sheet');

  capDoc = withNode(capDoc, { kind: 'cap-surface', version: 1, parent: solid(2), mode: 'solid' });
  const capRes = evalStrict(capDoc, 'Chain 2A cap->solid');
  assert.equal(capRes.bodies.length, 1);
  assert.equal(capRes.bodies[0].topology?.kind, 'solid');
  const capVol = brepMassProperties(capRes.breps[0].brep, 1).volume;
  assert.ok(capVol > 15000 && capVol < 25000, `expected square-to-circle frustum volume in (15000, 25000), got ${capVol}`);

  // 2B. 4-sided rectangular frustum Surface Loft -> bottom & top Patch surfaces -> Sew -> watertight solid
  let patchDoc = emptyDoc();
  patchDoc = withNode(patchDoc, { kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] }); // 0
  patchDoc = withNode(patchDoc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-10, -10],
    max: [10, 10],
    plane: { origin: [0, 0, 24], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  }); // 1
  patchDoc = withNode(patchDoc, { kind: 'surface-loft', version: 1, sections: [0, 1] }); // 2
  const rectEdgeLoop = (half: number, z: number) => {
    const pts: [number, number, number][] = [
      [-half, -half, z],
      [half, -half, z],
      [half, half, z],
      [-half, half, z],
    ];
    return pts.map((a, idx) => {
      const b = pts[(idx + 1) % 4];
      return {
        kind: 'curve' as const,
        id: `c${idx}`,
        degree: 1,
        knots: [0, 0, 1, 1],
        controlPoints: [a, b],
        weights: [1, 1],
      };
    });
  };
  patchDoc = withNode(patchDoc, { kind: 'surface-patch', version: 1, curves: rectEdgeLoop(15, 0), continuity: 'C0' }); // 3
  patchDoc = withNode(patchDoc, { kind: 'surface-patch', version: 1, curves: rectEdgeLoop(10, 24), continuity: 'C0' }); // 4
  const preSew = evalStrict(patchDoc, 'Chain 2B loft + 2 patches');
  assert.equal(preSew.bodies.length, 3);
  for (const b of preSew.bodies) assert.equal(b.topology?.kind, 'sheet');

  const sewCmd = commandById('sew');
  assert.ok(sewCmd, 'sew command must be registered');
  const sewCtx = makeCtx(patchDoc, preSew.bodies, { bodies: [0, 1, 2] });
  assert.equal(sewCmd.available(sewCtx).ok, true, `sew should be available for loft + 2 caps: ${JSON.stringify(sewCmd.available(sewCtx))}`);
  const sewnDoc = sewCmd.build!(sewCtx, { tol: 0.01 });
  const sewnRes = evalStrict(sewnDoc, 'Chain 2B sew->solid');
  const solidBody = sewnRes.bodies.find(b => b.topology?.kind === 'solid');
  assert.ok(solidBody, 'sewn loft + top/bottom patches must yield a watertight solid');
  // Exact frustum volume: (h/3) * (A1 + A2 + sqrt(A1*A2)) = (24/3)*(900 + 400 + 600) = 15200 mm^3
  assert.ok(
    Math.abs((solidBody.volume ?? 0) - 15200) < 5,
    `expected frustum volume 15200 mm^3, got ${solidBody.volume}`,
  );
});

test('Surface Chain 3: Extrude -> Offset -> Blend -> Thicken & Sew produce strict-valid sheets and solids', () => {
  // Two horizontal planar extruded sheets spaced apart in Y & Z -> offset sheet 1 -> smooth G1 blend -> thicken
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    points: [[0, 0], [30, 0]],
  }); // 0: line along X on XZ plane -> extruding along -Y yields horizontal XY sheet (y in [0, -12], z = 0)
  doc = withNode(doc, { kind: 'surface-extrude', version: 1, sketch: 0, distance: 12 }); // 1
  const ex1 = evalStrict(doc, 'Chain 3 extrude 1');
  assert.equal(ex1.bodies[0].topology?.kind, 'sheet');
  const ex1Face = ex1.bodies[0].mesh.faces[0].name;

  doc = withNode(doc, {
    kind: 'offset-surface',
    version: 1,
    parent: solid(1),
    faces: [ex1Face],
    distance: 4,
  }); // 2: offset horizontal sheet at z = ±4
  const offRes = evalStrict(doc, 'Chain 3 offset');
  const offBody = offRes.bodies.find(b => b.ref?.node === 2);
  assert.ok(offBody && offBody.topology?.kind === 'sheet', 'offset-surface must yield open sheet');

  // Second horizontal extruded sheet shifted in +Y (gap 24 mm) and +Z (gentle 4 mm step) for smooth G1 curvature
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    plane: { origin: [0, 24, 8], normal: [0, 1, 0], xAxis: [1, 0, 0] },
    points: [[0, 0], [30, 0]],
  }); // 3
  doc = withNode(doc, { kind: 'surface-extrude', version: 1, sketch: 3, distance: 12 }); // 4: y in [24, 36], z = 8
  const twoSheets = evalStrict(doc, 'Chain 3 two sheets');
  const idxA = twoSheets.bodies.findIndex(b => b.ref?.node === 2);
  const idxB = twoSheets.bodies.findIndex(b => b.ref?.node === 4);
  assert.ok(idxA >= 0 && idxB >= 0);

  // Pick inner Y boundary edge on offset sheet A (y ≈ 0) and inner Y boundary edge on sheet B (y ≈ 24)
  const edgeA = twoSheets.bodies[idxA].mesh.edges.findIndex(
    e => Math.abs((e.a[1] + e.b[1]) * 0.5 - 0) < 0.5 && Math.abs(e.a[0] - e.b[0]) > 10,
  );
  const edgeB = twoSheets.bodies[idxB].mesh.edges.findIndex(
    e => Math.abs((e.a[1] + e.b[1]) * 0.5 - 24) < 0.5 && Math.abs(e.a[0] - e.b[0]) > 10,
  );
  assert.ok(edgeA >= 0 && edgeB >= 0, 'expected opposing horizontal inner edges on offset & extruded sheets');

  const blendCmd = commandById('blend-surface');
  assert.ok(blendCmd);
  const blendCtx = makeCtx(doc, twoSheets.bodies, {
    edges: [
      { body: idxA, edge: edgeA },
      { body: idxB, edge: edgeB },
    ],
  });
  assert.equal(blendCmd.available(blendCtx).ok, true);
  doc = blendCmd.build!(blendCtx, { ...blendCmd.defaults!(blendCtx), continuity: 'g1', bulge1: 0.4, bulge2: 0.4 }); // 5
  const blendRes = evalStrict(doc, 'Chain 3 blend');
  const blendIdx = doc.nodes.length - 1;
  const blendBody = blendRes.bodies.find(b => b.ref?.node === blendIdx);
  assert.ok(blendBody && blendBody.topology?.kind === 'sheet', 'blend-surface must evaluate to strict sheet');

  // Thicken the offset sheet AND the smooth G1 blend surface into strict watertight solids
  const thickOffDoc = withNode(doc, { kind: 'thicken', parent: solid(2), thickness: 2 });
  const thickOffRes = evalStrict(thickOffDoc, 'Chain 3 thicken offset');
  const thickOffBody = thickOffRes.bodies.find(b => b.ref?.node === thickOffDoc.nodes.length - 1);
  assert.equal(thickOffBody?.topology?.kind, 'solid');
  assert.ok(Math.abs((thickOffBody?.volume ?? 0) - 30 * 12 * 2) < 5, `expected thickened offset volume 720 mm^3, got ${thickOffBody?.volume}`);

  const thickBlendDoc = withNode(doc, { kind: 'thicken', parent: solid(blendIdx), thickness: 1.5 });
  const thickBlendRes = evalStrict(thickBlendDoc, 'Chain 3 thicken blend');
  const thickBlendBody = thickBlendRes.bodies.find(b => b.ref?.node === thickBlendDoc.nodes.length - 1);
  assert.equal(thickBlendBody?.topology?.kind, 'solid');
  assert.ok((thickBlendBody?.volume ?? 0) > 100);

  // 3B. Closed box built from Surface Extrude walls + bottom sheet + Offset top sheet -> Sew -> watertight solid
  let boxDoc = emptyDoc();
  boxDoc = withNode(boxDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] }); // 0
  boxDoc = withNode(boxDoc, { kind: 'surface-extrude', version: 1, sketch: 0, distance: 12 }); // 1: 4 vertical walls (z in [0, 12])
  boxDoc = withNode(boxDoc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] },
    points: [[0, 0], [30, 0]],
  }); // 2
  boxDoc = withNode(boxDoc, { kind: 'surface-extrude', version: 1, sketch: 2, distance: 20 }); // 3: bottom sheet at z = 0
  const botEv = evalStrict(boxDoc, 'Chain 3B walls + bottom');
  const botBody = botEv.bodies.find(b => b.ref?.node === 3)!;
  const botFace = botBody.mesh.faces[0].name;
  const botNormalZ = botBody.mesh.faces[0].normal[2];
  boxDoc = withNode(boxDoc, {
    kind: 'offset-surface',
    version: 1,
    parent: solid(3),
    faces: [botFace],
    distance: botNormalZ >= 0 ? 12 : -12,
  }); // 4: top sheet at z = 12 via offset-surface
  const preSewBox = evalStrict(boxDoc, 'Chain 3B walls + bottom + offset top');
  assert.equal(preSewBox.bodies.length, 3);
  const sewCmd = commandById('sew');
  assert.ok(sewCmd);
  const sewBoxCtx = makeCtx(boxDoc, preSewBox.bodies, { bodies: [0, 1, 2] });
  assert.equal(sewCmd.available(sewBoxCtx).ok, true);
  boxDoc = sewCmd.build!(sewBoxCtx, { tol: 0.01 }); // 5
  const sewnBox = evalStrict(boxDoc, 'Chain 3B sew extrude+offset -> solid');
  const boxSolid = sewnBox.bodies.find(b => b.ref?.node === 5);
  assert.equal(boxSolid?.topology?.kind, 'solid');
  assert.ok(
    Math.abs((boxSolid?.volume ?? 0) - 30 * 20 * 12) < 1,
    `expected sewn extrude+offset solid volume 7200 mm^3, got ${boxSolid?.volume}`,
  );
});

test('Surface Chain 4: Solid -> Unstitch -> Edit (Flip) -> Sew restores exact watertight solid volume', () => {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }); // 0
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 20 }); // 1: V = 24000 mm^3
  const baseRes = evalStrict(doc, 'Chain 4 solid base');
  assert.equal(baseRes.bodies[0].topology?.kind, 'solid');

  // 1. Unstitch all 6 faces into 6 independent open sheets
  const unstitchCmd = commandById('unstitch-surface');
  assert.ok(unstitchCmd);
  const unstitchCtx = makeCtx(doc, baseRes.bodies, { bodies: [0] });
  assert.equal(unstitchCmd.available(unstitchCtx).ok, true);
  doc = unstitchCmd.build!(unstitchCtx, { scope: 'all' }); // 2
  const unstitchedRes = evalStrict(doc, 'Chain 4 unstitch all');
  assert.equal(unstitchedRes.bodies.length, 6);
  for (const b of unstitchedRes.bodies) assert.equal(b.topology?.kind, 'sheet');

  // 2. Edit one unstitched panel via Reverse Surface (normal flip)
  const reverseCmd = commandById('reverse-surface');
  assert.ok(reverseCmd);
  const revCtx = makeCtx(doc, unstitchedRes.bodies, { bodies: [0] });
  assert.equal(reverseCmd.available(revCtx).ok, true);
  doc = reverseCmd.build!(revCtx, {}); // 3
  const editedRes = evalStrict(doc, 'Chain 4 reverse panel 0');
  assert.equal(editedRes.bodies.length, 6);

  // 3. Sew all 6 edited open sheets back into a watertight solid with exact original volume (24000 mm^3)
  const sewCmd = commandById('sew');
  assert.ok(sewCmd);
  const sewCtx = makeCtx(doc, editedRes.bodies, { bodies: [0, 1, 2, 3, 4, 5] });
  assert.equal(sewCmd.available(sewCtx).ok, true);
  doc = sewCmd.build!(sewCtx, { tol: 0.01 }); // 4
  assert.equal(Object.keys(doc.outputs).length, 1, 'sew must consume all 6 unstitched/edited sheet bodies from doc.outputs');
  const sewnRes = evalStrict(doc, 'Chain 4 re-sew solid');
  assert.equal(sewnRes.bodies.length, 1);
  const sewnSolid = sewnRes.bodies.find(b => b.topology?.kind === 'solid');
  assert.ok(sewnSolid, 're-sewing all 6 unstitched+edited sheets must yield a watertight solid');
  assert.ok(
    Math.abs((sewnSolid.volume ?? 0) - 24000) < 1e-2,
    `expected restored solid volume 24000 mm^3, got ${sewnSolid.volume}`,
  );
});

test('Surface Chain 4B: Holed Solid (Bracket-01) -> Unstitch holed Top face -> immediate Sew restores exact single watertight solid (#4158, #4159)', () => {
  const baseDoc = starterDoc(); // 64 x 32 x 8 plate with Ø8 through-hole (V ≈ 15981.88 mm^3)
  const baseRes = evalStrict(baseDoc, 'Chain 4B starter bracket');
  assert.equal(baseRes.bodies.length, 1);
  assert.equal(baseRes.bodies[0].topology?.kind, 'solid');
  const baseVol = baseRes.bodies[0].volume!;
  const expectedVol = 64 * 32 * 8 - Math.PI * 16 * 8;
  assert.ok(Math.abs(baseVol - expectedVol) < 0.5, `baseVol=${baseVol}`);

  const topFaceIdx = baseRes.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topFaceIdx >= 0, 'expected +Z top planar face with through-hole');

  // 1. Unstitch Top face -> 2 open sheet bodies (7-face remainder + detached holed top face)
  const unstitchCmd = commandById('unstitch-surface')!;
  const unstitchCtx = makeCtx(baseDoc, baseRes.bodies, { faces: [{ body: 0, face: topFaceIdx }] });
  assert.equal(unstitchCmd.available(unstitchCtx).ok, true);
  let doc = unstitchCmd.build!(unstitchCtx, { scope: 'selected' });
  const unstitchedRes = evalStrict(doc, 'Chain 4B unstitch top face');
  assert.equal(unstitchedRes.bodies.length, 2);
  for (const b of unstitchedRes.bodies) assert.equal(b.topology?.kind, 'sheet');

  // 2. Immediately Sew both open sheet bodies -> exact 1 watertight solid restoring 15981.88 mm^3
  const sewCmd = commandById('sew')!;
  const sewCtx = makeCtx(doc, unstitchedRes.bodies, { bodies: [0, 1] });
  assert.equal(sewCmd.available(sewCtx).ok, true);
  doc = sewCmd.build!(sewCtx, { tol: 0 });
  assert.equal(Object.keys(doc.outputs).length, 1, 'sew must consume both open sheet bodies from doc.outputs');
  const sewnRes = evalStrict(doc, 'Chain 4B re-sew holed solid');
  assert.equal(sewnRes.bodies.length, 1, 'sew must consume both open sheet bodies and restore 1 solid');
  assert.equal(sewnRes.bodies[0].topology?.kind, 'solid');
  assert.ok(
    Math.abs((sewnRes.bodies[0].volume ?? 0) - expectedVol) < 0.5,
    `expected restored holed solid volume ${expectedVol.toFixed(2)} mm^3, got ${sewnRes.bodies[0].volume}`,
  );
});

test('Surface Chain 4C: 3-pt open polyline -> Surface Extrude -> Thicken 2mm (8 faces) -> Unstitch -> Flip -> Sew restores strict watertight solid (#4176)', () => {
  // 1. XY 3-point open polyline -> Surface Extrude (2-face open sheet)
  let doc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'polygon',
    points: [[-40, -10], [10, -10], [50, 30]],
    closed: false,
  });
  const surfExtCmd = commandById('surface-extrude')!;
  doc = surfExtCmd.build!(makeCtx(doc, [], { sketches: [0] }), { h: 40 });
  const surfRes = evalStrict(doc, 'Chain 4C surface-extrude');
  assert.equal(surfRes.bodies.length, 1);
  assert.equal(surfRes.bodies[0].topology?.kind, 'sheet');

  // 2. Thicken 2 mm -> 8-face closed solid (incl. two 6-sided non-quad L-bend caps)
  const thickenCmd = commandById('thicken')!;
  const thCtx = makeCtx(doc, surfRes.bodies, { bodies: [0] });
  doc = thickenCmd.build!(thCtx, { ...thickenCmd.defaults!(thCtx), t: 2, side: 'normal' });
  const thRes = evalStrict(doc, 'Chain 4C thicken 2mm');
  assert.equal(thRes.bodies.length, 1);
  assert.equal(thRes.bodies[0].topology?.kind, 'solid');
  const origVol = thRes.bodies[0].volume!;
  assert.ok(origVol > 4000, `expected thickened solid volume > 4000 mm^3, got ${origVol}`);

  // 3. Unstitch all -> 8 open sheet bodies
  const unstitchCmd = commandById('unstitch-surface')!;
  doc = unstitchCmd.build!(makeCtx(doc, thRes.bodies, { bodies: [0] }), { scope: 'all' });
  const unRes = evalStrict(doc, 'Chain 4C unstitch 8 faces');
  assert.equal(unRes.bodies.length, 8);
  for (const b of unRes.bodies) assert.equal(b.topology?.kind, 'sheet');

  // 4. Flip one sheet and select all 8 in reversed order (so the flipped inward sheet is first) -> Sew restores exact 1 solid
  const revCmd = commandById('reverse-surface')!;
  doc = revCmd.build!(makeCtx(doc, unRes.bodies, { bodies: [0] }), {});
  const revRes = evalStrict(doc, 'Chain 4C flip first sheet');
  const allReversed = revRes.bodies.map((_, idx) => idx).reverse();
  const sewCmd = commandById('sew')!;
  const sewCtx = makeCtx(doc, revRes.bodies, { bodies: allReversed });
  assert.equal(sewCmd.available(sewCtx).ok, true);
  const sewnDoc = sewCmd.build!(sewCtx, { tol: 0 });
  assert.equal(Object.keys(sewnDoc.outputs).length, 1, 'sew must consume all 8 unstitched sheets from doc.outputs');
  const sewnRes = evalStrict(sewnDoc, 'Chain 4C re-sew 8 sheets');
  assert.equal(sewnRes.bodies.length, 1);
  assert.equal(sewnRes.bodies[0].topology?.kind, 'solid');
  assert.ok(
    Math.abs((sewnRes.bodies[0].volume ?? 0) - origVol) < 0.5,
    `expected restored volume ${origVol.toFixed(2)} mm^3, got ${sewnRes.bodies[0].volume}`,
  );
  // Strict B-Rep tolerance cap & STEP export must both pass (not exceed linearToleranceCap on > 50mm parts)
  const sewnBrep = partBreps(sewnDoc)[0].brep;
  const strict = checkBrep(sewnBrep, { strict: true });
  assert.equal(strict.valid, true, `strict checkBrep failed: ${JSON.stringify(strict.issues)}`);
  const step = exportStudioStep(sewnDoc, { name: 'sewn_l_bend' });
  assert.equal(step.scope.nativeBodies, 1);

  // 5. Partial 7-of-8 selection still refuses cleanly with SEW_UNMATCHED_EDGES
  const partialDoc = sewCmd.build!(makeCtx(doc, revRes.bodies, { bodies: allReversed.slice(1) }), { tol: 0 });
  const partialRes = evaluateDoc(partialDoc, 1);
  assert.equal(partialRes.ok, false);
});

test('Surface Chain 5: Revolve / Rail-Revolve / Sweep -> Trim -> Thicken all produce strict watertight solids', () => {
  // 5A. Surface Revolve (open line -> cylinder/cone frustum) -> Trim by plane -> Thicken
  let revDoc = emptyDoc();
  revDoc = withNode(revDoc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    points: [[12, 0], [16, 24]],
  }); // 0
  revDoc = withNode(revDoc, {
    kind: 'surface-revolve',
    version: 1,
    sketch: 0,
    axis: { origin: [0, 0], direction: 'y' },
    angle: 180,
  }); // 1
  const revSheet = evalStrict(revDoc, 'Chain 5A revolve sheet');
  assert.equal(revSheet.bodies[0].topology?.kind, 'sheet');
  const revArea = brepSurfaceArea(revSheet.breps[0].brep);

  revDoc = withNode(revDoc, {
    kind: 'trim-surface',
    version: 1,
    parent: solid(1),
    tool: { kind: 'plane', origin: [0, 12, 0], normal: [0, 1, 0] },
    keep: 'positive',
  }); // 2
  const revTrim = evalStrict(revDoc, 'Chain 5A revolve trim');
  assert.equal(revTrim.bodies[0].topology?.kind, 'sheet');
  assert.ok(brepSurfaceArea(revTrim.breps[0].brep) < revArea * 0.75);

  revDoc = withNode(revDoc, { kind: 'thicken', parent: solid(2), thickness: 1.5 }); // 3
  const revThick = evalStrict(revDoc, 'Chain 5A revolve trim->thicken');
  assert.equal(revThick.bodies[0].topology?.kind, 'solid');
  assert.ok((revThick.bodies[0].volume ?? 0) > 200);

  // 5B. Rail-Revolve (open sheet, solid: false) -> Thicken -> watertight solid
  let rrDoc = emptyDoc();
  rrDoc = withNode(rrDoc, {
    kind: 'sketch',
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    profile: 'polygon',
    closed: false,
    points: [[14, 0], [10, 20]],
  }); // 0
  rrDoc = withNode(rrDoc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-14, -14],
    max: [14, 14],
  }); // 1
  rrDoc = withNode(rrDoc, {
    kind: 'rail-revolve',
    version: 1,
    profile: 0,
    rail: 1,
    axis: { origin: [0, 0], direction: 'y' },
    scaleMode: 'radial-proportional',
    capEnds: false,
    solid: false,
  }); // 2
  const rrSheet = evalStrict(rrDoc, 'Chain 5B rail-revolve sheet');
  assert.equal(rrSheet.bodies[0].topology?.kind, 'sheet');

  rrDoc = withNode(rrDoc, { kind: 'thicken', parent: solid(2), thickness: 1.5 }); // 3
  const rrThick = evalStrict(rrDoc, 'Chain 5B rail-revolve->thicken');
  assert.equal(rrThick.bodies[0].topology?.kind, 'solid');
  assert.ok((rrThick.bodies[0].volume ?? 0) > 1000);

  // 5C. Surface Sweep (open straight strip along straight path) -> Trim -> Thicken -> watertight solid
  let swDoc = emptyDoc();
  swDoc = withNode(swDoc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    points: [[-10, 0], [10, 0]],
  }); // 0
  swDoc = withNode(swDoc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    points: [[0, 0], [0, 30]],
  }); // 1
  swDoc = withNode(swDoc, {
    kind: 'surface-sweep',
    version: 1,
    profile: 0,
    path: 1,
    orientation: 'perpendicular',
  }); // 2
  const swSheet = evalStrict(swDoc, 'Chain 5C sweep sheet');
  assert.equal(swSheet.bodies[0].topology?.kind, 'sheet');

  swDoc = withNode(swDoc, {
    kind: 'trim-surface',
    version: 1,
    parent: solid(2),
    tool: { kind: 'plane', origin: [0, 0, 15], normal: [0, 0, 1] },
    keep: 'positive',
  }); // 3
  const swTrim = evalStrict(swDoc, 'Chain 5C sweep trim');
  assert.equal(swTrim.bodies[0].topology?.kind, 'sheet');

  swDoc = withNode(swDoc, { kind: 'thicken', parent: solid(3), thickness: 1.5 }); // 4
  const swThick = evalStrict(swDoc, 'Chain 5C sweep trim->thicken');
  assert.equal(swThick.bodies[0].topology?.kind, 'solid');
  assert.ok((swThick.bodies[0].volume ?? 0) > 100);
});

test('Surface Chain 6: Network Surface & Ruled Surface -> Sew / Boundary Fill -> watertight solid', () => {
  // 6A. Ruled Surface 4-wall skirt around rectangular base + bottom & top Patch -> Sew -> watertight solid
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }); // 0
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 }); // 1
  const baseEv = evalStrict(doc, 'Chain 6A base');
  const topFace = baseEv.bodies[0].mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;
  const topEdges = baseEv.bodies[0].mesh.edges.filter(e => e.faces.includes(topFace.index));
  const topEdgeNames = [...new Set(topEdges.flatMap(e => e.names))];
  assert.equal(topEdgeNames.length, 4);

  // Vertical 0°-draft ruled skirt from z = 10 to z = 25 (4 planar faces)
  doc = captureSignatures(withNode(doc, {
    kind: 'ruled-surface',
    version: 1,
    parent: solid(1),
    edges: topEdgeNames,
    referenceFace: topFace.name,
    directionMode: 'normal',
    length: 15,
    draftAngle: 0,
    cornerMode: 'miter',
  }), baseEv.bodies); // 2

  const quadLoopAtZ = (z: number) => {
    const pts: [number, number, number][] = [[0, 0, z], [40, 0, z], [40, 30, z], [0, 30, z]];
    return pts.map((a, idx) => ({
      kind: 'curve' as const,
      id: `q${idx}`,
      degree: 1,
      knots: [0, 0, 1, 1],
      controlPoints: [a, pts[(idx + 1) % 4]],
      weights: [1, 1],
    }));
  };
  doc = withNode(doc, { kind: 'surface-patch', version: 1, curves: quadLoopAtZ(10), continuity: 'C0' }); // 3 (bottom cap)
  doc = withNode(doc, { kind: 'surface-patch', version: 1, curves: quadLoopAtZ(25), continuity: 'C0' }); // 4 (top cap)
  const preSew = evalStrict(doc, 'Chain 6A ruled skirt + 2 patches');
  const ruledIdx = preSew.bodies.findIndex(b => b.ref?.node === 2);
  const botIdx = preSew.bodies.findIndex(b => b.ref?.node === 3);
  const topIdx = preSew.bodies.findIndex(b => b.ref?.node === 4);
  assert.ok(ruledIdx >= 0 && botIdx >= 0 && topIdx >= 0);

  const sewCmd = commandById('sew');
  assert.ok(sewCmd);
  const sewCtx = makeCtx(doc, preSew.bodies, { bodies: [ruledIdx, botIdx, topIdx] });
  assert.equal(sewCmd.available(sewCtx).ok, true);
  doc = sewCmd.build!(sewCtx, { tol: 0.01 }); // 5
  const sewnRes = evalStrict(doc, 'Chain 6A ruled + patches -> sew');
  const sewnSolid = sewnRes.bodies.find(b => b.ref?.node === 5);
  assert.equal(sewnSolid?.topology?.kind, 'solid');
  assert.ok(
    Math.abs((sewnSolid?.volume ?? 0) - 40 * 30 * 15) < 1,
    `expected sewn ruled-skirt solid volume 18000 mm^3, got ${sewnSolid?.volume}`,
  );

  // 6B. Network Surface (sculpted Gordon sheet) -> Thicken -> watertight solid
  const netCmd = commandById('network-surface');
  assert.ok(netCmd);
  const netCtx = makeCtx(emptyDoc(), []);
  let netDoc = netCmd.build!(netCtx, {
    ...netCmd.defaults!(netCtx),
    width: 60,
    depth: 40,
    uCrown: 6,
    vCrown: 4,
    centerHeight: 10,
    twist: 0,
    mode: 'smooth',
  }); // 0
  const netEv = evalStrict(netDoc, 'Chain 6B network sheet');
  assert.equal(netEv.bodies[0].topology?.kind, 'sheet');

  netDoc = withNode(netDoc, { kind: 'thicken', parent: solid(0), thickness: 2 }); // 1
  const netThick = evalStrict(netDoc, 'Chain 6B network->thicken');
  assert.equal(netThick.bodies[0].topology?.kind, 'solid');
  assert.ok((netThick.bodies[0].volume ?? 0) > 3000, `expected thickened network volume > 3000, got ${netThick.bodies[0].volume}`);
});

test('Surface Chain 7 (#4157 locks): Loft -> Offset (outward & inward), curved Loft -> Extend (edge-picked + expect) -> Trim, curved Sweep -> Trim -> Thicken, and open-sheet Split-Face', () => {
  // 7A. Smooth 3-section curved NURBS Loft (quadratic Bezier arches, R > 30 mm) -> Offset Surface (+5, +1, -1, -4 mm) + edge-picked Extend -> Trim
  let loftDoc = emptyDoc();
  loftDoc = withNode(loftDoc, {
    kind: 'sketch',
    profile: 'curve',
    curves: [{
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[-25, 0, 0], [0, 6, 0], [25, 0, 0]],
      weights: [1, 1, 1],
    }],
  }); // 0
  loftDoc = withNode(loftDoc, {
    kind: 'sketch',
    profile: 'curve',
    curves: [{
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[-22, 2, 0], [0, 10, 0], [22, 2, 0]],
      weights: [1, 1, 1],
    }],
    plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  }); // 1
  loftDoc = withNode(loftDoc, {
    kind: 'sketch',
    profile: 'curve',
    curves: [{
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[-18, 1, 0], [0, 7, 0], [18, 1, 0]],
      weights: [1, 1, 1],
    }],
    plane: { origin: [0, 0, 40], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  }); // 2
  loftDoc = withNode(loftDoc, { kind: 'surface-loft', version: 1, sections: [0, 1, 2], smooth: true }); // 3
  const loftRes = evalStrict(loftDoc, 'Chain 7A smooth NURBS loft');
  assert.equal(loftRes.bodies[0].topology?.kind, 'sheet');
  const loftFaceNames = loftRes.bodies[0].mesh.faces.map(f => f.name);
  assert.ok(loftFaceNames.length >= 1);

  // Outward (+5, +1 mm) and inward (-1, -4 mm) offset on smooth curved lofted NURBS
  for (const dist of [5, 1, -1, -4]) {
    const offDoc = captureSignatures(withNode(loftDoc, {
      kind: 'offset-surface',
      version: 1,
      parent: solid(3),
      faces: loftFaceNames,
      distance: dist,
    }), loftRes.bodies);
    const offRes = evalStrict(offDoc, `Chain 7A loft offset ${dist}mm`);
    const offBody = offRes.bodies.find(b => b.ref?.node === 4);
    assert.ok(offBody && offBody.topology?.kind === 'sheet', `loft offset ${dist}mm must yield strict open sheet`);
    assert.ok(offBody.mesh.positions.length > 30, `loft offset ${dist}mm must tessellate cleanly`);
  }

  // Edge-picked Extend Surface (with captureSignatures -> expect) -> Trim by X=0 & Z=20 planes on curved loft
  const topEdge = loftRes.bodies[0].mesh.edges.find(
    e => Math.abs((e.a[2] + e.b[2]) * 0.5 - 40) < 1.5 && e.names.length > 0,
  );
  assert.ok(topEdge, 'expected top edge on smooth lofted NURBS');
  const extLoftDoc = captureSignatures(withNode(loftDoc, {
    kind: 'extend-surface',
    version: 1,
    parent: solid(3),
    edges: [topEdge.names[0]],
    distance: 8,
    mode: 'natural',
  }), loftRes.bodies); // 4
  const extLoftRes = evalStrict(extLoftDoc, 'Chain 7A curved loft edge-picked extend');
  const extLoftArea = brepSurfaceArea(extLoftRes.breps[0].brep);
  assert.ok(extLoftArea > brepSurfaceArea(loftRes.breps[0].brep) + 100);

  for (const [label, origin, normal] of [
    ['X=0', [0, 0, 0] as [number, number, number], [1, 0, 0] as [number, number, number]],
    ['Z=20', [0, 0, 20] as [number, number, number], [0, 0, 1] as [number, number, number]],
  ]) {
    const trimmedDoc = withNode(extLoftDoc, {
      kind: 'trim-surface',
      version: 1,
      parent: solid(4),
      tool: { kind: 'plane', origin, normal },
      keep: 'positive',
    });
    const trimRes = evalStrict(trimmedDoc, `Chain 7A extended loft trim ${label}`);
    assert.equal(trimRes.bodies[0].topology?.kind, 'sheet');
    const trimmedArea = brepSurfaceArea(trimRes.breps[0].brep);
    assert.ok(
      trimmedArea > 100 && trimmedArea < extLoftArea * 0.85,
      `expected ${label} trimmed area < 85% of ${extLoftArea}, got ${trimmedArea}`,
    );
  }

  // 7B. Smooth curved-profile Surface Sweep -> Plane Trim (Z=15) -> Thicken -> strict watertight solid (#1437)
  let swDoc = emptyDoc();
  swDoc = withNode(swDoc, {
    kind: 'sketch',
    profile: 'curve',
    curves: [{
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[-10, 0, 0], [0, 6, 0], [10, 0, 0]],
      weights: [1, 1, 1],
    }],
  }); // 0
  swDoc = withNode(swDoc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    points: [[0, 0], [0, 30]],
  }); // 1
  swDoc = withNode(swDoc, {
    kind: 'surface-sweep',
    version: 1,
    profile: 0,
    path: 1,
    orientation: 'perpendicular',
  }); // 2
  const swSheet = evalStrict(swDoc, 'Chain 7B curved sweep sheet');
  const swFullArea = brepSurfaceArea(swSheet.breps[0].brep);

  swDoc = withNode(swDoc, {
    kind: 'trim-surface',
    version: 1,
    parent: solid(2),
    tool: { kind: 'plane', origin: [0, 0, 15], normal: [0, 0, 1] },
    keep: 'positive',
  }); // 3
  const swTrim = evalStrict(swDoc, 'Chain 7B curved sweep trim Z=15');
  assert.equal(swTrim.bodies[0].topology?.kind, 'sheet');
  const swTrimArea = brepSurfaceArea(swTrim.breps[0].brep);
  assert.ok(
    swTrimArea > swFullArea * 0.35 && swTrimArea < swFullArea * 0.65,
    `expected trimmed sweep area (~50% of ${swFullArea}), got ${swTrimArea}`,
  );

  swDoc = withNode(swDoc, { kind: 'thicken', parent: solid(3), thickness: 1.5 }); // 4
  const swThick = evalStrict(swDoc, 'Chain 7B curved sweep trim->thicken');
  assert.equal(swThick.bodies[0].topology?.kind, 'solid');
  assert.ok((swThick.bodies[0].volume ?? 0) > 200);

  // 7C. Open-sheet Split Face (projected curve split on open sheet + isocline split on open cylinder sheet -> Thicken)
  let sheetSplitDoc = emptyDoc();
  sheetSplitDoc = withNode(sheetSplitDoc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] },
    points: [[-20, 0], [20, 0]],
  }); // 0
  sheetSplitDoc = withNode(sheetSplitDoc, { kind: 'surface-extrude', version: 1, sketch: 0, distance: 30 }); // 1 (planar XY sheet z=0, x in [-20,20], y in [0,30])
  const sheetEv = evalStrict(sheetSplitDoc, 'Chain 7C base open sheet');
  const sheetFaceName = sheetEv.bodies[0].mesh.faces[0].name;
  assert.equal(sheetEv.breps[0].brep.faces.length, 1);

  sheetSplitDoc = withNode(sheetSplitDoc, {
    kind: 'project-curve',
    version: 1,
    parent: solid(1),
    faces: [sheetFaceName],
    curves: [{
      kind: 'curve',
      id: 'split_line',
      degree: 1,
      knots: [0, 0, 1, 1],
      controlPoints: [[0, -5, 10], [0, 35, 10]],
      weights: [1, 1],
    }],
    mode: 'along-direction',
    direction: [0, 0, -1],
  }); // 2
  sheetSplitDoc = withNode(sheetSplitDoc, {
    kind: 'split-face',
    parent: solid(1),
    face: sheetFaceName,
    curveNode: 2,
  }); // 3
  const splitSheetRes = evalStrict(sheetSplitDoc, 'Chain 7C open-sheet split-face by curve');
  assert.equal(splitSheetRes.bodies[0].topology?.kind, 'sheet');
  assert.equal(splitSheetRes.breps[0].brep.faces.length, 2, 'open-sheet split-face must split 1 face into 2 strict sheet faces');

  // Open cylindrical sheet split by isocline pull vector -> Thicken into watertight solid
  let cylSheetDoc = emptyDoc();
  cylSheetDoc = withNode(cylSheetDoc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 }); // 0
  cylSheetDoc = withNode(cylSheetDoc, { kind: 'surface-extrude', version: 1, sketch: 0, distance: 24 }); // 1 (open cylinder sheet)
  const cylEv = evalStrict(cylSheetDoc, 'Chain 7C open cylinder sheet');
  const cylFace = cylEv.bodies[0].mesh.faces[0].name;
  cylSheetDoc = withNode(cylSheetDoc, {
    kind: 'split-face',
    parent: solid(1),
    face: cylFace,
    pull: [1, 0, 0],
  }); // 2
  const cylSplitRes = evalStrict(cylSheetDoc, 'Chain 7C open-cylinder split-face by pull');
  assert.equal(cylSplitRes.bodies[0].topology?.kind, 'sheet');
  assert.equal(
    cylSplitRes.breps[0].brep.faces.length,
    cylEv.breps[0].brep.faces.length + 1,
    'open cylinder sheet split-face must increase face count by 1',
  );

  cylSheetDoc = withNode(cylSheetDoc, { kind: 'thicken', parent: solid(2), thickness: 1.5 }); // 3
  const cylThick = evalStrict(cylSheetDoc, 'Chain 7C split open sheet -> thicken');
  assert.equal(cylThick.bodies[0].topology?.kind, 'solid');
  assert.ok((cylThick.bodies[0].volume ?? 0) > 2000);
});

test('Surface Chain 8 (#4182): Offset-plane 30mm rectangular Surface Loft -> Extend 2mm -> Trim Z=15 (keep both & positive)', () => {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [32, 26] }); // 0
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [5.5, 5],
    max: [26.5, 21],
    plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  }); // 1
  doc = withNode(doc, { kind: 'surface-loft', version: 1, sections: [0, 1] }); // 2
  const loftRes = evalStrict(doc, 'Chain 8 loft');
  assert.equal(loftRes.bodies.length, 1);
  assert.equal(loftRes.bodies[0].topology?.kind, 'sheet');

  // Extend one face by 2 mm using extendSurfaceCommand (exact Studio path)
  const extCmd = commandById('extend-surface');
  assert.ok(extCmd);
  const extCtx = makeCtx(doc, loftRes.bodies, { faces: [{ body: 0, face: 0 }] });
  assert.equal(extCmd.available(extCtx).ok, true);
  doc = extCmd.build!(extCtx, { ...extCmd.defaults!(extCtx), distance: 2 }); // 3
  const extRes = evalStrict(doc, 'Chain 8 extend 2mm');
  assert.equal(extRes.bodies.length, 1);

  // Trim at default Z=15 (and Z=0, Z=25) with keep: 'both', 'positive', 'negative' (#4182)
  const trimCmd = commandById('trim-surface');
  assert.ok(trimCmd);
  const trimCtx = makeCtx(doc, extRes.bodies, { faces: [{ body: 0, face: 0 }] });
  assert.equal(trimCmd.available(trimCtx).ok, true);
  for (const offset of [15, 0, 25]) {
    for (const keep of ['both', 'positive', 'negative'] as const) {
      const trimDoc = trimCmd.build!(trimCtx, { axis: 'z', offset, keep });
      const trimRes = evalStrict(trimDoc, `Chain 8 trim z=${offset} keep=${keep}`);
      assert.ok(trimRes.bodies.length >= 1, `z=${offset} keep=${keep} must succeed`);
    }
  }
});

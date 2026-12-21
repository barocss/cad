import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { commandById, type Ctx, type Selection } from '../src/app/commands';
import { extrudeCommand } from '../src/app/profileCommands';
import { refOf } from '../src/app/bodyRef';
import { emptyDoc, starterDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps, type BodyResult } from '../src/engine/evaluate';
import { captureSignatures } from '../src/engine/references';
import { isRefusal } from '../src/engine/refusal';

function makeCtx(doc: StudioDoc, bodies: BodyResult[], selection: Partial<Selection> = {}): Ctx {
  return {
    doc,
    bodies,
    selection: {
      bodies: selection.bodies ?? [],
      faces: selection.faces ?? [],
      edges: selection.edges ?? [],
      sketches: selection.sketches ?? [],
      planes: selection.planes ?? [],
      direct: selection.direct ?? [],
    },
    activeSketch: null,
    sketchPlane: null,
  };
}

function evalBodies(doc: StudioDoc, label: string): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.equal(res.ok, true, `${label}: ${res.ok ? '' : `${res.error.title} — ${res.error.hint ?? ''}`}`);
  return res.bodies;
}

describe('Wave 7 kernel & model hardening (studio#649, studio#696, studio#614)', () => {
  it('direct Extrude on either pocket floor of a multi-region cut succeeds without false BAD_REFERENCE (studio#649)', () => {
    // Bracket-01 (64 x 32 x 8 mm with Ø8 center hole at (32, 16))
    const base = starterDoc();
    const baseBodies = evalBodies(base, 'Bracket-01 base');
    assert.equal(baseBodies.length, 1);

    // 2 disjoint regions on the z = 8 top face:
    // Region 1: 12 x 16 rectangle [6..18, 6..22] (area = 192 mm²)
    // Region 2: Ø10 circle centered at (50, 16) (area = 25π ≈ 78.5398 mm²)
    const twoRegionSketch = withNode(base, {
      kind: 'sketch',
      on: refOf(baseBodies[0]),
      plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [6, 6],
      max: [18, 22],
      regions: [[{ kind: 'arc', start: [55, 16], center: [50, 16], direction: 'ccw' }]],
    });
    const sketchIdx = twoRegionSketch.nodes.length - 1;
    const cutCtx = makeCtx(twoRegionSketch, baseBodies, { sketches: [sketchIdx] });
    assert.equal(extrudeCommand.available(cutCtx).ok, true);
    const cutDoc = extrudeCommand.build!(cutCtx, {
      ...extrudeCommand.defaults!(cutCtx),
      op: 'cut',
      h: 4,
    });
    const cutBodies = evalBodies(cutDoc, '2-region pocket cut');
    assert.equal(cutBodies.length, 1);
    const cutVol = cutBodies[0].volume!;
    const expectedCutVol = baseBodies[0].volume! - 4 * (12 * 16 + Math.PI * 25);
    assert.ok(Math.abs(cutVol - expectedCutVol) < 1.0, `cutVol=${cutVol} vs expected=${expectedCutVol}`);

    // Confirm B-Rep has seam-disambiguated pocket floor faces (#1 / #2) at z = 4 while mesh strips #\d+$
    const [{ brep: cutBrep }] = partBreps(cutDoc);
    assert.equal(checkBrep(cutBrep, { strict: true }).valid, true);
    const pocketFloors = cutBodies[0].mesh.faces
      .map((f, idx) => ({ f, idx }))
      .filter(({ f }) => f.kind === 'plane' && f.normal[2] > 0.99 && Math.abs(f.centroid[2] - 4) < 0.05);
    assert.equal(pocketFloors.length, 2, 'expected 2 distinct pocket floor faces at z = 4');
    const disambiguatedBrepFloors = cutBrep.faces.filter(bf => pocketFloors.some(pf => pf.f.id === bf.id && /#\d+$/.test(bf.name ?? '')));
    assert.equal(disambiguatedBrepFloors.length, 2, 'expected B-Rep pocket floors to carry #1/#2 suffix');

    // Extrude Join (+2 mm) directly on EACH pocket floor face must succeed and add +2 * area
    for (const { f, idx } of pocketFloors) {
      const floorCtx = makeCtx(cutDoc, cutBodies, { faces: [{ body: 0, face: idx }] });
      assert.equal(extrudeCommand.available(floorCtx).ok, true);
      const raisedDoc = extrudeCommand.build!(floorCtx, {
        ...extrudeCommand.defaults!(floorCtx),
        op: 'join',
        h: 2,
      });
      const raisedBodies = evalBodies(raisedDoc, `extrude join pocket floor ${f.id}`);
      assert.equal(raisedBodies.length, 1);
      const [{ brep: raisedBrep }] = partBreps(raisedDoc);
      const strict = checkBrep(raisedBrep, { strict: true });
      assert.equal(strict.valid, true, strict.issues.join('; '));
      const expectedArea = f.centroid[0] < 30 ? 12 * 16 : Math.PI * 25;
      const expectedGain = 2 * expectedArea;
      assert.ok(
        Math.abs(raisedBodies[0].volume! - (cutVol + expectedGain)) < 0.25,
        `expected analytic volume gain ${expectedGain.toFixed(4)}, got ${raisedBodies[0].volume! - cutVol}`,
      );
    }

    // Tampered face identity on a pocket floor must still refuse with BAD_REFERENCE
    const tamperedBodies = structuredClone(cutBodies);
    tamperedBodies[0].mesh.faces[pocketFloors[0].idx].id = 'stale_missing_face_id';
    const staleCtx = makeCtx(cutDoc, tamperedBodies, { faces: [{ body: 0, face: pocketFloors[0].idx }] });
    assert.throws(
      () => extrudeCommand.build!(staleCtx, { ...extrudeCommand.defaults!(staleCtx), op: 'join', h: 2 }),
      err => isRefusal(err, 'BAD_REFERENCE'),
    );
  });

  it('Sheet Louver & Bead defaults avoid face cutouts/edges and surface clear overflow hints (studio#696)', () => {
    const convertCmd = commandById('sheet-convert')!;
    const beadCmd = commandById('sheet-bead')!;
    const louverCmd = commandById('sheet-louver')!;
    assert.ok(convertCmd && beadCmd && louverCmd);

    // (a) Clean 120 x 80 x 1.5 mm sheet plate preserves canonical 24x8x4 x 3 louver defaults
    let largePlate = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] });
    largePlate = withNode(largePlate, { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 2, kFactor: 0.44 });
    const largeBodies = evalBodies(largePlate, '120x80 sheet plate');
    const largeTop = largeBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
    const largeCtx = makeCtx(largePlate, largeBodies, { faces: [{ body: 0, face: largeTop }] });
    const largeDefs = louverCmd.defaults!(largeCtx);
    assert.equal(largeDefs.length, 24);
    assert.equal(largeDefs.width, 8);
    assert.equal(largeDefs.count, 3);
    assert.equal(largeDefs.spacing, 12);
    const largeLouverDoc = louverCmd.build!(largeCtx, largeDefs);
    evalBodies(largeLouverDoc, '120x80 canonical louver');

    // (b) 64 x 32 x 1.5 mm sheet plate -> Bead with defaults -> Louver with defaults on the SAME top face
    let compactPlate = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] });
    compactPlate = withNode(compactPlate, { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 2, kFactor: 0.44 });
    const compactBodies = evalBodies(compactPlate, '64x32 sheet plate');
    const compactTop = compactBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
    const beadCtx = makeCtx(compactPlate, compactBodies, { faces: [{ body: 0, face: compactTop }] });
    const beadedDoc = beadCmd.build!(beadCtx, beadCmd.defaults!(beadCtx));
    const beadedBodies = evalBodies(beadedDoc, '64x32 sheet bead');
    const beadedTop = beadedBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99 && f.area > 400);
    assert.ok(beadedTop >= 0, 'expected remaining top skin face after Bead');
    const louverAfterBeadCtx = makeCtx(beadedDoc, beadedBodies, { faces: [{ body: 0, face: beadedTop }] });
    const louverAfterBeadDoc = louverCmd.build!(louverAfterBeadCtx, louverCmd.defaults!(louverAfterBeadCtx));
    const louverAfterBeadBodies = evalBodies(louverAfterBeadDoc, '64x32 louver after bead');
    assert.equal(louverAfterBeadBodies.length, 1);
    assert.equal(checkBrep(partBreps(louverAfterBeadDoc)[0].brep, { strict: true }).valid, true);

    // (c) Starter Bracket-01 (64 x 32 x 8 mm with center hole) -> Convert to Sheet -> Bead defaults -> Louver defaults
    const bracket = starterDoc();
    const bracketBodies = evalBodies(bracket, 'Bracket-01 for sheet conversion');
    const bracketTop = bracketBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
    const convCtx = makeCtx(bracket, bracketBodies, { faces: [{ body: 0, face: bracketTop }] });
    const convDoc = convertCmd.build!(convCtx, convertCmd.defaults!(convCtx));
    const convBodies = evalBodies(convDoc, 'Bracket-01 converted to sheet');
    const convTop = convBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
    const convBeadCtx = makeCtx(convDoc, convBodies, { faces: [{ body: 0, face: convTop }] });
    const convBeadDoc = beadCmd.build!(convBeadCtx, beadCmd.defaults!(convBeadCtx));
    const convBeadBodies = evalBodies(convBeadDoc, 'Bracket-01 sheet bead');
    const convBeadTop = convBeadBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99 && f.area > 400);
    const convLouverCtx = makeCtx(convBeadDoc, convBeadBodies, { faces: [{ body: 0, face: convBeadTop }] });
    const convLouverDoc = louverCmd.build!(convLouverCtx, louverCmd.defaults!(convLouverCtx));
    const convLouverBodies = evalBodies(convLouverDoc, 'Bracket-01 sheet louver after bead');
    assert.equal(convLouverBodies.length, 1);

    // (d) Manual out-of-bounds louver maps to concise structured FriendlyError (hint <= 120 chars)
    const overflowDoc = louverCmd.build!(largeCtx, { ...largeDefs, length: 200 });
    const overflowEv = evaluateDoc(overflowDoc, 1);
    assert.equal(overflowEv.ok, false);
    if (!overflowEv.ok) {
      assert.equal(overflowEv.error.title, 'Louver footprint exceeds sheet face');
      assert.ok(overflowEv.error.hint && overflowEv.error.hint.length <= 120, `hint too long: ${overflowEv.error.hint}`);
    }
  });

  it('Unstitch -> Sew round-trip succeeds on >64-face thickened curved sheet solids up to 256 targets (studio#614)', () => {
    const surfExtCmd = commandById('surface-extrude')!;
    const thickenCmd = commandById('thicken')!;
    const unstitchCmd = commandById('unstitch-surface')!;
    const sewCmd = commandById('sew')!;

    // Open multi-arc S-curve extruded 20 mm as an open surface, then thickened 2 mm -> >64-face closed solid (~98 faces)
    let doc = withNode(emptyDoc(), {
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'arc', start: [-60, 0], center: [-40, 0], direction: 'cw' },
        { kind: 'arc', start: [-20, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'arc', start: [20, 0], center: [40, 0], direction: 'cw' },
      ],
      end: [60, 0],
      closed: false,
    });
    doc = surfExtCmd.build!(makeCtx(doc, [], { sketches: [0] }), { distance: 20 });
    const surfBodies = evalBodies(doc, 'curved surface-extrude 20 mm');
    assert.equal(surfBodies.length, 1);
    assert.equal(surfBodies[0].topology?.kind, 'sheet');

    const thCtx = makeCtx(doc, surfBodies, { bodies: [0] });
    doc = thickenCmd.build!(thCtx, { ...thickenCmd.defaults!(thCtx), t: 2, side: 'normal' });
    const thickBodies = evalBodies(doc, 'thicken curved sheet 2 mm');
    assert.equal(thickBodies.length, 1);
    assert.equal(thickBodies[0].topology?.kind, 'solid');
    const origVol = thickBodies[0].volume!;
    assert.ok(origVol > 3500, `expected positive solid volume, got ${origVol}`);

    // Unstitch all faces -> > 64 open sheet bodies (76 sheets)
    doc = unstitchCmd.build!(makeCtx(doc, thickBodies, { bodies: [0] }), { scope: 'all' });
    const unstitchedBodies = evalBodies(doc, 'unstitch curved thickened solid');
    assert.ok(
      unstitchedBodies.length > 64,
      `expected > 64 unstitched open sheet bodies to exercise raised target limit, got ${unstitchedBodies.length}`,
    );
    for (const b of unstitchedBodies) assert.equal(b.topology?.kind, 'sheet');

    // Select all unstitched sheet bodies -> Sew must be available and restore 1 strict watertight solid
    const allIndices = unstitchedBodies.map((_, idx) => idx);
    const sewCtx = makeCtx(doc, unstitchedBodies, { bodies: allIndices });
    assert.deepEqual(sewCmd.available(sewCtx), { ok: true });
    const sewnDoc = sewCmd.build!(sewCtx, { tol: 0 });
    const sewnBodies = evalBodies(sewnDoc, `sew ${unstitchedBodies.length} sheets`);
    assert.equal(sewnBodies.length, 1);
    assert.equal(sewnBodies[0].topology?.kind, 'solid');
    assert.ok(
      Math.abs((sewnBodies[0].volume ?? 0) - origVol) < 0.5,
      `expected restored solid volume ${origVol.toFixed(2)}, got ${sewnBodies[0].volume}`,
    );
    const [{ brep: sewnBrep }] = partBreps(sewnDoc);
    const strict = checkBrep(sewnBrep, { strict: true });
    assert.equal(strict.valid, true, strict.issues.join('; '));
  });

  it('Draft 5° followed by Split or Linear pattern succeeds without false REFERENCE_MOVED across box and cylinder solids (studio#606)', () => {
    const draftCmd = commandById('draft')!;
    const splitCmd = commandById('split')!;
    const patternCmd = commandById('linear-pattern')!;
    assert.ok(draftCmd && splitCmd && patternCmd);

    // (a) Box solid: single-face Draft 5° (with Studio commit captureSignatures) -> Split & Linear pattern
    let boxDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
    boxDoc = withNode(boxDoc, { kind: 'extrude', sketch: 0, height: 15 });
    const boxBodies = evalBodies(boxDoc, 'box pre-draft');
    const sideFace = boxBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[2]) < 0.01);
    const draftBoxCtx = makeCtx(boxDoc, boxBodies, { faces: [{ body: 0, face: sideFace }] });
    let draftedBox = draftCmd.build!(draftBoxCtx, { ...draftCmd.defaults!(draftBoxCtx), deg: 5 });
    draftedBox = captureSignatures(draftedBox, boxBodies);
    const draftedBoxBodies = evalBodies(draftedBox, 'box drafted 5 deg');

    // Even if an upstream draft node starts unsigned (e.g. template/import/preview), committing Split on post-draft bodies
    // must NOT stamp post-draft tilted normals onto the upstream draft's parent signature!
    const unsignedDraftBox: StudioDoc = {
      ...draftedBox,
      nodes: draftedBox.nodes.map(n => (n.kind === 'draft' ? { ...n, sigs: undefined } : n)),
    };
    for (const baseDraftDoc of [draftedBox, unsignedDraftBox]) {
      const splitCtx = makeCtx(baseDraftDoc, draftedBoxBodies, { bodies: [0] });
      let splitDoc = splitCmd.build!(splitCtx, splitCmd.defaults!(splitCtx));
      splitDoc = captureSignatures(splitDoc, draftedBoxBodies);
      const splitBodies = evalBodies(splitDoc, 'box draft -> split');
      assert.equal(splitBodies.length, 2);

      const patCtx = makeCtx(baseDraftDoc, draftedBoxBodies, { bodies: [0] });
      let patDoc = patternCmd.build!(patCtx, { ...patternCmd.defaults!(patCtx), count: 2, spacing: 55 });
      patDoc = captureSignatures(patDoc, draftedBoxBodies);
      const patBodies = evalBodies(patDoc, 'box draft -> linear-pattern');
      assert.ok(patBodies.length >= 1);
    }

    // (b) Cylinder solid: cylinder wall Draft 5° (#1/#2 native half-faces) -> Split & Linear pattern
    let cylDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 });
    cylDoc = withNode(cylDoc, { kind: 'extrude', sketch: 0, height: 20 });
    const cylBodies = evalBodies(cylDoc, 'cylinder pre-draft');
    const cylWall = cylBodies[0].mesh.faces.findIndex(f => f.exact?.kind === 'cylinder');
    assert.ok(cylWall >= 0);
    const draftCylCtx = makeCtx(cylDoc, cylBodies, { faces: [{ body: 0, face: cylWall }] });
    let draftedCyl = draftCmd.build!(draftCylCtx, { ...draftCmd.defaults!(draftCylCtx), deg: 5 });
    draftedCyl = captureSignatures(draftedCyl, cylBodies);
    const draftedCylNode = draftedCyl.nodes[draftedCyl.nodes.length - 1];
    assert.equal(draftedCylNode.kind, 'draft');
    if (draftedCylNode.kind === 'draft') {
      assert.ok(draftedCylNode.sigs && Object.keys(draftedCylNode.sigs).length === 2, 'expected #1/#2 pre-draft cylinder signatures');
    }
    const draftedCylBodies = evalBodies(draftedCyl, 'cylinder drafted 5 deg');

    const splitCylCtx = makeCtx(draftedCyl, draftedCylBodies, { bodies: [0] });
    let splitCylDoc = splitCmd.build!(splitCylCtx, splitCmd.defaults!(splitCylCtx));
    splitCylDoc = captureSignatures(splitCylDoc, draftedCylBodies);
    const splitCylBodies = evalBodies(splitCylDoc, 'cylinder draft -> split');
    assert.equal(splitCylBodies.length, 2);

    const patCylCtx = makeCtx(draftedCyl, draftedCylBodies, { bodies: [0] });
    let patCylDoc = patternCmd.build!(patCylCtx, { ...patCylCtx && patternCmd.defaults!(patCylCtx), count: 2, spacing: 35 });
    patCylDoc = captureSignatures(patCylDoc, draftedCylBodies);
    const patCylBodies = evalBodies(patCylDoc, 'cylinder draft -> linear-pattern');
    assert.ok(patCylBodies.length >= 1);
  });

  it('picking a Hole cylindrical wall unlocks and executes Linear cut pattern even after Fillet/Draft modifiers (studio#616)', () => {
    const holeCmd = commandById('hole')!;
    const filletCmd = commandById('fillet')!;
    const linearCutCmd = commandById('linear-feature-pattern')!;
    assert.ok(holeCmd && filletCmd && linearCutCmd);

    // 1. Extrude 80 x 36 x 12 mm plate -> drill Ø6 through-hole at (16, 18) -> add Fillet R2 on an outer edge
    let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 36] });
    doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 12 });
    let bodies = evalBodies(doc, '80x36x12 plate');
    const topFace = bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
    const holeCtx = makeCtx(doc, bodies, { faces: [{ body: 0, face: topFace }] });
    doc = holeCmd.build!(holeCtx, { ...holeCmd.defaults!(holeCtx), d: 6, c0: 16, c1: 18, end: 'through' });
    bodies = evalBodies(doc, 'plate with Ø6 hole');

    const outerEdge = bodies[0].mesh.edges.findIndex(e => e.straight && e.names.some(n => /side/.test(n)));
    assert.ok(outerEdge >= 0);
    const filletCtx = makeCtx(doc, bodies, { edges: [{ body: 0, edge: outerEdge }] });
    doc = filletCmd.build!(filletCtx, { ...filletCmd.defaults!(filletCtx), r: 2 });
    doc = captureSignatures(doc, bodies);
    bodies = evalBodies(doc, 'filleted plate with Ø6 hole');
    const volBeforePattern = bodies[0].volume!;

    // Without picking the hole face, the body leaf is `fillet`, so linear-feature-pattern requires picking a feature face
    assert.equal(linearCutCmd.available(makeCtx(doc, bodies, { bodies: [0] })).ok, false);

    // Picking the Ø6 hole cylindrical wall face unlocks linear-feature-pattern and repeats the Ø6 hole 3x (+2 holes)
    const holeWallIdx = bodies[0].mesh.faces.findIndex(f => f.exact?.kind === 'cylinder' && Math.abs((f.radius ?? 0) - 3) < 0.05);
    assert.ok(holeWallIdx >= 0, 'expected Ø6 hole cylindrical wall face');
    const pickHoleCtx = makeCtx(doc, bodies, { faces: [{ body: 0, face: holeWallIdx }] });
    assert.deepEqual(linearCutCmd.available(pickHoleCtx), { ok: true });

    const patternedDoc = linearCutCmd.build!(pickHoleCtx, { axis: 'x', spacing: 15, count: 3 });
    const patternedBodies = evalBodies(patternedDoc, '3x linear cut pattern of earlier Ø6 hole after fillet');
    assert.equal(patternedBodies.length, 1);
    const expectedRemoved = 2 * Math.PI * 9 * 12; // 2 additional interior Ø6 x 12 mm through-holes at x=55, x=70
    assert.ok(
      Math.abs((volBeforePattern - patternedBodies[0].volume!) - expectedRemoved) < 1.0,
      `expected 2 repeated Ø6 holes to remove ${expectedRemoved.toFixed(2)} mm^3, got ${volBeforePattern - patternedBodies[0].volume!}`,
    );
    assert.equal(checkBrep(partBreps(patternedDoc)[0].brep, { strict: true }).valid, true);
  });
});

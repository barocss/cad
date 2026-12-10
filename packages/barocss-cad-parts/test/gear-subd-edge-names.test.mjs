import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, finishBrepEdges, subdBrep } from '@barocss/cad';
import { bevelGear, internalGear, spurGear, spurRack, worm } from '../src/index.ts';

function assertDeterministicFacePairNames(brep, label) {
  assert.ok(brep.edges.length > 0, `${label}: expected edges`);
  const faceNameById = new Map(brep.faces.map(f => [f.id, f.name ?? f.id]));
  const loopFaceById = new Map(brep.loops.map(l => [l.id, l.face]));
  const coedgesByEdge = new Map();
  for (const c of brep.coedges) {
    const faceId = loopFaceById.get(c.loop);
    if (!faceId) continue;
    const fname = faceNameById.get(faceId);
    let list = coedgesByEdge.get(c.edge);
    if (!list) {
      list = [fname];
      coedgesByEdge.set(c.edge, list);
    } else if (!list.includes(fname)) {
      list.push(fname);
    }
  }

  const seen = new Set();
  for (const edge of brep.edges) {
    assert.equal(typeof edge.name, 'string', `${label}: edge ${edge.id} missing name`);
    assert.ok(edge.name.length > 0, `${label}: edge ${edge.id} empty name`);
    assert.ok(!seen.has(edge.name), `${label}: duplicate edge name ${edge.name}`);
    seen.add(edge.name);
    const faces = (coedgesByEdge.get(edge.id) ?? []).slice().sort();
    assert.ok(faces.length >= 1, `${label}: edge ${edge.name} has no incident faces`);
    const base = faces.join('|');
    assert.ok(
      edge.name === base || edge.name.startsWith(`${base}#`),
      `${label}: edge ${edge.name} does not follow <faceA>|<faceB> base ${base}`,
    );
  }
}

function cubeCage(s, creases) {
  return {
    positions: [
      -s, -s, 0, s, -s, 0, s, s, 0, -s, s, 0,
      -s, -s, 2 * s, s, -s, 2 * s, s, s, 2 * s, -s, s, 2 * s,
    ],
    faces: [
      [0, 3, 2, 1], [4, 5, 6, 7],
      [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
    ],
    creases,
  };
}

function torusCage(nu, nv, R = 16, r = 5) {
  const positions = [];
  const faces = [];
  for (let i = 0; i < nu; i++) {
    const u = (2 * Math.PI * i) / nu;
    for (let j = 0; j < nv; j++) {
      const v = (2 * Math.PI * j) / nv;
      const rad = R + r * Math.cos(v);
      positions.push(rad * Math.cos(u), rad * Math.sin(u), r * Math.sin(v));
    }
  }
  const idx = (i, j) => ((i + nu) % nu) * nv + ((j + nv) % nv);
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      faces.push([idx(i, j), idx(i + 1, j), idx(i + 1, j + 1), idx(i, j + 1)]);
    }
  }
  return { positions, faces };
}

test('all gear generators produce unique deterministic <faceA>|<faceB> edge names and support downstream chamfer/fillet', () => {
  const spurGen = spurGear({ module: 2, teeth: 16, faceWidth: 10, boreDiameter: 8, rootPolicy: 'generated' }, { id: 'g' }).brep;
  const spurGenRepeat = spurGear({ module: 2, teeth: 16, faceWidth: 10, boreDiameter: 8, rootPolicy: 'generated' }, { id: 'g' }).brep;
  assertDeterministicFacePairNames(spurGen, 'spur-gear@1');
  assert.deepEqual(spurGen.edges.map(e => e.name), spurGenRepeat.edges.map(e => e.name));

  const boreEdge = spurGen.edges.find(e => e.name.includes('bore#1') && e.name.includes('face0'));
  assert.ok(boreEdge, 'expected named bore rim edge');
  for (const kind of ['chamfer', 'fillet']) {
    const finished = finishBrepEdges(spurGen, [boreEdge.name], 0.4, kind, `spur_bore_${kind}`);
    const check = checkBrep(finished, { strict: true });
    assert.equal(check.valid, true, check.issues.join('\n'));
  }

  const tipEdge = spurGen.edges.find(e => e.name.includes('face0') && e.name.includes('tip#1'));
  assert.ok(tipEdge, 'expected named tooth tip edge');
  const tipFillet = finishBrepEdges(spurGen, [tipEdge.name], 0.25, 'fillet', 'spur_tip_fillet');
  assert.equal(checkBrep(tipFillet, { strict: true }).valid, true);

  const spurStd = spurGear({ module: 2, teeth: 20, faceWidth: 10, boreDiameter: 8 }, { id: 'gs' }).brep;
  assertDeterministicFacePairNames(spurStd, 'spur-gear@0');

  const helical = spurGear({ normalModule: 2, teeth: 18, faceWidth: 10, helixAngle: 20, hand: 'right', boreDiameter: 8 }, { id: 'gh' }).brep;
  assertDeterministicFacePairNames(helical, 'helical-gear');
  const helicalBore = helical.edges.find(e => e.name.includes('bore#1') && e.name.includes('face0'));
  assert.ok(helicalBore);
  assert.equal(checkBrep(finishBrepEdges(helical, [helicalBore.name], 0.35, 'chamfer', 'helical_chamfer'), { strict: true }).valid, true);
  assert.equal(checkBrep(finishBrepEdges(helical, [helicalBore.name], 0.35, 'fillet', 'helical_fillet'), { strict: true }).valid, true);

  const ring = internalGear({ module: 2, teeth: 40, faceWidth: 10, rimDiameter: 100 }, { id: 'gi' }).brep;
  assertDeterministicFacePairNames(ring, 'internal-gear');
  const ringRim = ring.edges.find(e => e.name.includes('face0') && e.name.includes('rim#1'));
  assert.ok(ringRim);
  assert.equal(checkBrep(finishBrepEdges(ring, [ringRim.name], 0.5, 'chamfer', 'ring_chamfer'), { strict: true }).valid, true);
  assert.equal(checkBrep(finishBrepEdges(ring, [ringRim.name], 0.5, 'fillet', 'ring_fillet'), { strict: true }).valid, true);

  const bevel = bevelGear({ module: 2, teeth: 20, mateTeeth: 40, faceWidth: 10, boreDiameter: 10 }, { id: 'gb' }).brep;
  assertDeterministicFacePairNames(bevel, 'bevel-gear-straight');
  const bevelBore = bevel.edges.find(e => e.name.includes('bore#1') && e.name.includes('heel'));
  assert.ok(bevelBore);
  assert.equal(checkBrep(finishBrepEdges(bevel, [bevelBore.name], 0.4, 'fillet', 'bevel_fillet'), { strict: true }).valid, true);

  const spiral = bevelGear({ module: 3, teeth: 20, mateTeeth: 40, faceWidth: 20, spiralAngle: 35, hand: 'left', cutterRadius: 60 }, { id: 'gbs' }).brep;
  assertDeterministicFacePairNames(spiral, 'bevel-gear-spiral');

  const rack = spurRack({ module: 2, teeth: 8, faceWidth: 10, height: 10 }, { id: 'gr' }).brep;
  assertDeterministicFacePairNames(rack, 'spur-rack');

  const wm = worm({ axialModule: 3, starts: 2, diameter: 44, hand: 'right', length: 40, form: 'ZI', boreDiameter: 12 }, { id: 'gw' }).brep;
  assertDeterministicFacePairNames(wm, 'worm');
});

test('subd bodies assign deterministic <faceA>|<faceB> edge names across creased, flat, torus, and open sheets and support downstream fillet/chamfer', () => {
  const creased = subdBrep(cubeCage(15, [[0, 1], [1, 2], [2, 3], [3, 0]]), { id: 'sd' });
  const creasedRepeat = subdBrep(cubeCage(15, [[0, 1], [1, 2], [2, 3], [3, 0]]), { id: 'sd' });
  assert.equal(creased.edges.length, 48);
  assertDeterministicFacePairNames(creased, 'subd-creased');
  assert.deepEqual(creased.edges.map(e => e.name), creasedRepeat.edges.map(e => e.name));

  const bottomCrease = creased.edges.find(e => e.name === 'sd.cap0_0|sd.cap5_1');
  assert.ok(bottomCrease, 'expected bottom creased edge sd.cap0_0|sd.cap5_1');
  const creasedFillet = finishBrepEdges(creased, [bottomCrease.name], 0.5, 'fillet', 'sd_fillet');
  const creasedChk = checkBrep(creasedFillet, { strict: true });
  assert.equal(creasedChk.valid, true, creasedChk.issues.join('\n'));

  const flatCage = cubeCage(15, [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ]);
  const flat = subdBrep(flatCage, { id: 'sdf' });
  assert.equal(flat.edges.length, 12);
  assertDeterministicFacePairNames(flat, 'subd-flat');

  const topLoop = [
    'sdf.patch1|sdf.patch2',
    'sdf.patch1|sdf.patch3',
    'sdf.patch1|sdf.patch4',
    'sdf.patch1|sdf.patch5',
  ];
  const corner3 = [
    'sdf.patch1|sdf.patch2',
    'sdf.patch1|sdf.patch5',
    'sdf.patch2|sdf.patch5',
  ];
  for (const [label, edges, kind] of [
    ['flat 1 edge chamfer', [topLoop[0]], 'chamfer'],
    ['flat 4 top chamfer', topLoop, 'chamfer'],
    ['flat 3 corner chamfer', corner3, 'chamfer'],
    ['flat 1 edge fillet', [topLoop[0]], 'fillet'],
    ['flat 4 top fillet', topLoop, 'fillet'],
    ['flat 3 corner fillet', corner3, 'fillet'],
  ]) {
    const out = finishBrepEdges(flat, edges, 2, kind, `sd_${kind}_${edges.length}`);
    const check = checkBrep(out, { strict: true });
    assert.equal(check.valid, true, `${label}: ${check.issues.join('\n')}`);
  }

  const torus = subdBrep(torusCage(6, 4), { id: 'sdt' });
  assertDeterministicFacePairNames(torus, 'subd-torus');

  const openGrid = subdBrep({
    positions: [
      0, 0, 0, 10, 0, 0, 20, 0, 0,
      0, 10, 0, 10, 10, 2, 20, 10, 0,
      0, 20, 0, 10, 20, 0, 20, 20, 0,
    ],
    faces: [[0, 1, 4, 3], [1, 2, 5, 4], [3, 4, 7, 6], [4, 5, 8, 7]],
  }, { id: 'sdo' });
  assertDeterministicFacePairNames(openGrid, 'subd-open-sheet');
});

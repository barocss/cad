import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import type { StudioDoc } from '../src/doc/types';
import {
  breakDerivedLink,
  derivePartFromMaster,
  evaluateDoc,
  inspectDerivedLinks,
  setParameterExpression,
  snapshotOf,
  syncDerivedPart,
  syncMasterWorkspace,
} from '../src/engine';

function makeMasterHousingDoc(w = 100, d = 60, h = 40, wall = 3): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: { W: w, D: d, H: h, wall },
    nodes: [
      {
        id: 'n0',
        kind: 'sketch',
        name: 'OuterEnvelope',
        profile: 'rectangle',
        min: [0, 0],
        max: [{ parameter: 'W' }, { parameter: 'D' }],
      },
      {
        id: 'n1',
        kind: 'extrude',
        name: 'MasterShell',
        sketch: 0,
        height: { parameter: 'H' },
      },
      {
        id: 'n2',
        kind: 'offset-plane',
        name: 'PartingPlane',
        source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
        offset: { parameter: 'H' },
      },
      {
        id: 'n3',
        kind: 'sketch',
        name: 'MountingHoleLayout',
        planeRef: 2,
        profile: 'circle',
        radius: 5,
        center: [20, 20],
      },
    ],
    outputs: {
      outerShell: { node: 1, side: 'solid' },
    },
    nextId: 4,
  };
}

describe('Derived Part & Top-Down Master Modeling (#2173 Part 6)', () => {
  it('selectively derives bodies, planes, sketches, and parameters, then regenerates downstream child features on master update', () => {
    const master = makeMasterHousingDoc(100, 60, 40, 3);

    const derived = derivePartFromMaster({
      masterId: 'master-enclosure',
      masterDoc: master,
      masterLabel: 'Master Enclosure',
      bodies: [{ masterOutputKey: 'outerShell', localOutputKey: 'housingBase', name: 'Housing Base' }],
      planes: ['n2'],
      sketches: ['n3'],
      parameters: ['W', 'H', 'wall'],
      parameterPrefix: 'm_',
    });

    assert.equal(derived.report.changed, true);
    assert.deepEqual(derived.report.missingRefs, []);
    assert.equal(derived.doc.parameters.m_W, 100);
    assert.equal(derived.doc.parameters.m_H, 40);
    assert.equal(derived.doc.parameters.m_wall, 3);
    assert.equal(derived.doc.derivedLinks?.length, 1);

    // Add downstream child feature: formula parameter + boss extruded from the derived sketch n1 on derived plane n0
    let childDoc = setParameterExpression(derived.doc, 'bossHeight', 'm_wall * 4');
    assert.equal(childDoc.parameters.bossHeight, 12);

    const derivedSketchIdx = childDoc.nodes.findIndex(n => n.kind === 'sketch');
    assert.ok(derivedSketchIdx >= 0, 'derived sketch should exist');
    const bossIdx = childDoc.nodes.length;
    childDoc = {
      ...childDoc,
      nodes: [
        ...childDoc.nodes,
        { id: `n${childDoc.nextId}`, kind: 'extrude', name: 'CenterBoss', sketch: derivedSketchIdx, height: { parameter: 'bossHeight' } },
      ],
      outputs: { ...childDoc.outputs, centerBoss: { node: bossIdx, side: 'solid' } },
      nextId: childDoc.nextId + 1,
    };

    const eval1 = evaluateDoc(childDoc, 1);
    assert.equal(eval1.ok, true, eval1.ok ? '' : eval1.error);
    const snap1 = snapshotOf(childDoc);
    const baseBrep1 = snap1.outputs.find(o => o.id === 'n2')?.brep;
    assert.ok(baseBrep1);
    assert.ok(Math.abs(brepMassProperties(baseBrep1, 1).volume - 100 * 60 * 40) < 1e-2);

    // Verify link status is up-to-date before master edit
    const statusBefore = inspectDerivedLinks(childDoc, { 'master-enclosure': master });
    assert.equal(statusBefore[0].status, 'up-to-date');

    // Update Master parameters: W 100 -> 140, wall 3 -> 5
    const masterV2 = makeMasterHousingDoc(140, 60, 40, 5);
    const statusDirty = inspectDerivedLinks(childDoc, { 'master-enclosure': masterV2 });
    assert.equal(statusDirty[0].status, 'out-of-date');

    // Sync child in-place -> preserves downstream boss node & recomputes bossHeight = 5 * 4 = 20!
    const synced = syncDerivedPart(childDoc, masterV2);
    assert.equal(synced.reports.length, 1);
    assert.equal(synced.reports[0].changed, true);
    assert.equal(synced.doc.parameters.m_W, 140);
    assert.equal(synced.doc.parameters.m_wall, 5);
    assert.equal(synced.doc.parameters.bossHeight, 20);

    const eval2 = evaluateDoc(synced.doc, 2);
    assert.equal(eval2.ok, true, eval2.ok ? '' : eval2.error);
    const snap2 = snapshotOf(synced.doc);
    const baseBrep2 = snap2.outputs.find(o => o.id === 'n2')?.brep;
    const bossBrep2 = snap2.outputs.find(o => o.id === `n${bossIdx}`)?.brep;
    assert.ok(baseBrep2 && bossBrep2);
    assert.ok(Math.abs(brepMassProperties(baseBrep2, 1).volume - 140 * 60 * 40) < 1e-2);
    assert.ok(Math.abs(brepMassProperties(bossBrep2, 1).volume - Math.PI * 25 * 20) < 1e-1);

    // Re-sync with unchanged master is a deterministic no-op
    const noOp = syncDerivedPart(synced.doc, masterV2);
    assert.equal(noOp.reports[0].changed, false);
  });

  it('supports associative Mirror (right-hand part) and uniform shrinkage Scale + Translate transforms', () => {
    // Offset box in +X ([10, 50] x [0, 30] x [0, 20])
    const leftMaster: StudioDoc = {
      format: 'barocss-cad-model',
      schema: 3,
      units: 'mm',
      parameters: { len: 40 },
      nodes: [
        { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [{ parameter: 'len', offset: 10 }, 30] },
        { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
      ],
      outputs: { leftBracket: { node: 1, side: 'solid' } },
      nextId: 2,
    };

    // Derive right-hand mirrored bracket across YZ plane (x -> -x)
    const right = derivePartFromMaster({
      masterId: 'left-bracket',
      masterDoc: leftMaster,
      bodies: [{ masterOutputKey: 'leftBracket', localOutputKey: 'rightBracket' }],
      transform: { mirror: 'yz' },
    });
    const rightSnap = snapshotOf(right.doc);
    const rightBrep = rightSnap.outputs[0].brep;
    assert.equal(checkBrep(rightBrep).valid, true, 'mirrored derived B-rep must be valid');
    const xs = rightBrep.vertices.map(v => v.point[0]);
    assert.ok(Math.abs(Math.min(...xs) - -50) < 1e-6 && Math.abs(Math.max(...xs) - -10) < 1e-6);
    assert.ok(Math.abs(brepMassProperties(rightBrep, 1).volume - 40 * 30 * 20) < 1e-2);

    // Derive shrinkage-compensated mold insert (scale 1.02 + translate [0, 0, 5])
    const mold = derivePartFromMaster({
      masterId: 'left-bracket',
      masterDoc: leftMaster,
      bodies: ['leftBracket'],
      transform: { scale: 1.02, translate: [0, 0, 5] },
    });
    const moldBrep = snapshotOf(mold.doc).outputs[0].brep;
    assert.equal(checkBrep(moldBrep).valid, true, 'scaled derived B-rep must be valid');
    const expectedVol = 40 * 30 * 20 * 1.02 ** 3;
    assert.ok(Math.abs(brepMassProperties(moldBrep, 1).volume - expectedVol) < 1e-1);
    const zs = moldBrep.vertices.map(v => v.point[2]);
    assert.ok(Math.abs(Math.min(...zs) - 5) < 1e-6);
  });

  it('propagates multi-level Master -> Enclosure -> Mold DAG in topological order and rejects cycles', () => {
    const masterV1 = makeMasterHousingDoc(80, 50, 30, 2);
    const enclosureV1 = derivePartFromMaster({
      masterId: 'master',
      masterDoc: masterV1,
      bodies: [{ masterOutputKey: 'outerShell', localOutputKey: 'enclosureBody' }],
      parameters: ['W'],
    }).doc;
    const moldV1 = derivePartFromMaster({
      masterId: 'enclosure',
      masterDoc: enclosureV1,
      bodies: [{ masterOutputKey: 'enclosureBody', localOutputKey: 'moldBody' }],
      transform: { scale: 1.015 },
    }).doc;

    // Edit master width 80 -> 120 and sync whole workspace in reverse insertion order to verify topological sort
    const masterV2 = makeMasterHousingDoc(120, 50, 30, 2);
    const ws = syncMasterWorkspace({
      mold: moldV1,
      enclosure: enclosureV1,
      master: masterV2,
    });

    assert.ok(ws.order.indexOf('master') < ws.order.indexOf('enclosure'));
    assert.ok(ws.order.indexOf('enclosure') < ws.order.indexOf('mold'));
    const moldBrep = snapshotOf(ws.docs.mold).outputs[0].brep;
    const expectedVol = 120 * 50 * 30 * 1.015 ** 3;
    assert.ok(Math.abs(brepMassProperties(moldBrep, 1).volume - expectedVol) < 1e-1);

    // Cycle detection: master depends on mold -> must refuse with [DERIVED_CYCLE]
    const cyclicMaster: StudioDoc = {
      ...masterV2,
      derivedLinks: [
        { id: 'bad', masterId: 'mold', masterFingerprint: '0', bodies: [], sketches: [], planes: [], parameters: [] },
      ],
    };
    assert.throws(
      () => syncMasterWorkspace({ master: cyclicMaster, enclosure: ws.docs.enclosure, mold: ws.docs.mold }),
      /DERIVED_CYCLE/,
    );
  });

  it('reports broken-source / missing-master and cleanly freezes geometry via breakDerivedLink', () => {
    const master = makeMasterHousingDoc(100, 60, 40, 3);
    const child = derivePartFromMaster({
      masterId: 'master-1',
      masterDoc: master,
      bodies: ['outerShell'],
      parameters: ['W'],
    });

    // Missing master
    const missing = inspectDerivedLinks(child.doc, {});
    assert.equal(missing[0].status, 'missing-master');

    // Broken source (master deleted output key 'outerShell')
    const masterBroken: StudioDoc = { ...master, outputs: {} };
    const broken = inspectDerivedLinks(child.doc, { 'master-1': masterBroken });
    assert.equal(broken[0].status, 'broken-source');
    assert.ok(broken[0].missingRefs.includes('body:outerShell'));

    // Break link -> freezes local geometry, removes derivedLinks
    const brokenFree = breakDerivedLink(child.doc, child.link.id);
    assert.equal(brokenFree.derivedLinks, undefined);
    assert.equal(evaluateDoc(brokenFree, 1).ok, true);
  });
});

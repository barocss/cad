import test from 'node:test';
import assert from 'node:assert/strict';
import { assembly, part, Location } from '../src/api';
import { evaluateDoc, evaluatePlaced } from '../src/engine/evaluate';
import { placedBase, placedDoc } from '../src/engine/placedDoc';
import { placementOf } from '../src/engine/placement';
import { instanceLookOf } from '../src/assembly/looks';
import { setBodyPhysicalOverride } from '../src/assembly';
import { evaluateDocStability } from '../src/analysis/engineeringPhysics';

test('#1082: Assembly.setPartLook normalizes live leaf body.key (after shell/union) to root lookKey', () => {
  // Multi-feature part whose final leaf body.key differs from its root lookKey (b1).
  const cover = part('cover')
    .box({ w: 60, d: 40, h: 20, x: -30, y: -20, z: 0 })
    .union(q => q.cylinder({ r: 8, h: 6, x: 10, y: 0, z: 20 }));
  const base = part('block').box({ w: 80, d: 60, h: 40, x: -40, y: -30, z: 0 });
  const ev = evaluateDoc(cover.doc, 10);
  assert.ok(ev.ok);
  const leafKey = ev.bodies[0].key;
  assert.notEqual(leafKey, 'b1', 'leaf body key after union should differ from root b1');

  const asm = assembly('engine', base)
    .addPart('valve-cover', cover, { at: Location.at([0, 0, 40]) })
    .setPartLook('valve-cover', leafKey, { color: '#b8322a' });

  const inst = asm.doc.instances![0];
  assert.equal(inst.looks?.['b1']?.color, '#b8322a', 'stored override normalized to root lookKey b1');
  const resolved = instanceLookOf(inst, ev.bodies[0]);
  assert.equal(resolved.color, '#b8322a', 'renderer look lookup resolves the red color');
});

test('#1082: evaluateDocStability with placedInstanceBodies includes support base instance (no false tipping)', () => {
  // Base part has a narrow rear lip at z = -10 (tipping alone!), while a wide flat oil-pan instance sits at z = -20.
  const base = part('block')
    .box({ w: 60, d: 80, h: 40, x: -30, y: -40, z: 0 })
    .union(q => q.box({ w: 60, d: 4, h: 10, x: -30, y: -40, z: -10 }));
  const oilPan = part('oil-pan').box({ w: 70, d: 90, h: 20, x: -35, y: -45, z: 0 });
  const asm = assembly('v6', base).addPart('oil-pan', oilPan, { at: Location.at([0, 0, -20]) });

  const baseEv = evaluateDoc(asm.doc, 20);
  assert.ok(baseEv.ok);
  const alone = evaluateDocStability(asm.doc, baseEv.bodies, { includeInstances: false });
  assert.equal(alone?.status, 'tipping', 'base part alone tips on its narrow rear lip');

  const inst = asm.doc.instances![0];
  const instEv = evaluatePlaced(placedDoc(inst, asm.doc), placedBase(inst, asm.doc), placementOf(inst), 21);
  assert.ok(instEv.ok);
  const withPan = evaluateDocStability(asm.doc, baseEv.bodies, {
    includeInstances: true,
    placedInstanceBodies: new Map([[inst.id, instEv.bodies]]),
  });
  assert.equal(withPan?.status, 'stable', 'full assembly resting on flat oil-pan instance is stable');
  assert.ok((withPan?.marginMm ?? 0) > 10);
});

test('#5263: evaluateDocStability traverses posed flexible sub-assembly joints and handles empty container entries in placedInstanceBodies', () => {
  // Base pedestal: 100 x 100 x 20 mm centered at origin (x in [-50, 50], y in [-50, 50]), overridden to 1.8 kg at [0,0,10].
  const basePart = part('pedestal').box({ w: 100, d: 100, h: 20, x: -50, y: -50, z: 0 });
  // Flexible crane sub-assembly: fixed hub (0.2 kg at [0,0,10]) + boom hinged at origin extending along +Y (3.0 kg at [0, 140, 10]).
  // When boom rotates -90 deg around Z, its CoM swings from [0, 140, 10] to [+140, 0, 10], shifting combined CoM X to:
  // (1.8 * 0 + 0.2 * 0 + 3.0 * 140) / 5.0 = +84.0 mm -> 34.0 mm outside the [-50, +50] base footprint (tipping, margin = -34.0 mm)!
  const hub = part('hub').cylinder({ r: 12, h: 20, x: 0, y: 0, z: 0 });
  const boom = part('boom').cylinder({ r: 12, h: 20, x: 0, y: 0, z: 0 });

  let subAsmDoc = assembly('crane-sub', hub)
    .addPart('boom', boom, { at: Location.at([0, 0, 20]) })
    .doc;
  const boomId = subAsmDoc.instances![0].id;
  const hubKey = evaluateDoc(hub.doc, 31).ok ? (evaluateDoc(hub.doc, 31) as { ok: true; bodies: readonly { key: string }[] }).bodies[0].key : 'b1';
  const pedKey = evaluateDoc(basePart.doc, 32).ok ? (evaluateDoc(basePart.doc, 32) as { ok: true; bodies: readonly { key: string }[] }).bodies[0].key : 'b1';
  subAsmDoc = setBodyPhysicalOverride(subAsmDoc, hubKey, {
    massKg: 0.2,
    centerOfMassLocal: [0, 0, 10],
    provenance: 'measured',
  });
  subAsmDoc = {
    ...subAsmDoc,
    instances: subAsmDoc.instances!.map(i => ({
      ...i,
      physicalOverride: { massKg: 3.0, centerOfMassLocal: [0, 140, 10], provenance: 'measured' },
    })),
    mates: [
      { id: 'm1', kind: 'concentric', a: { part: 'base', face: 'n1.side0' }, b: { part: boomId, face: 'n1.side0' } },
      { id: 'm2', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: boomId, face: 'n1.bottom' } },
    ],
  };

  // Top assembly: pedestal base (1.8 kg) + flexible sub-assembly container at [0, 0, 20] with joint posed to -90 deg
  const topDoc = {
    ...setBodyPhysicalOverride(basePart.doc, pedKey, {
      massKg: 1.8,
      centerOfMassLocal: [0, 0, 10],
      provenance: 'measured',
    }),
    instances: [
      {
        id: 'crane_sub',
        name: 'Flexible Crane Sub-Assembly',
        position: [0, 0, 20] as [number, number, number],
        rotation: [0, 0, 0] as [number, number, number],
        doc: subAsmDoc,
        joints: { [`base~${boomId}`]: -Math.PI / 2 },
      },
    ],
  };

  const baseEv = evaluateDoc(topDoc, 30);
  assert.ok(baseEv.ok);

  // Path A: recursive evaluation (no placedInstanceBodies)
  const resRec = evaluateDocStability(topDoc, baseEv.bodies, { includeInstances: true });
  assert.ok(resRec);
  assert.equal(resRec.status, 'tipping', `expected tipping, got ${resRec.status} (margin=${resRec.marginMm})`);
  assert.ok(Math.abs(resRec.centerOfMassMm[0] - 84.0) < 0.5, `comX=${resRec.centerOfMassMm[0]} res=${JSON.stringify({ totalMassKg: resRec.totalMassKg, com: resRec.centerOfMassMm, margin: resRec.marginMm })}`);
  assert.ok(Math.abs(resRec.marginMm - -34.0) < 0.5, `margin=${resRec.marginMm}`);

  // Path B: worker-cache fast path with placedInstanceBodies (container has empty direct bodies -> must recurse into posed flexible sub-assembly!)
  const resCached = evaluateDocStability(topDoc, baseEv.bodies, {
    includeInstances: true,
    placedInstanceBodies: new Map([['crane_sub', []]]),
  });
  assert.ok(resCached);
  assert.equal(resCached.status, 'tipping');
  assert.ok(Math.abs(resCached.centerOfMassMm[0] - 84.0) < 0.5, `cached comX=${resCached.centerOfMassMm[0]}`);
  assert.ok(Math.abs(resCached.marginMm - -34.0) < 0.5, `cached margin=${resCached.marginMm}`);
});

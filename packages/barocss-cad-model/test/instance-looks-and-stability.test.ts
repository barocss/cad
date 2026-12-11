import test from 'node:test';
import assert from 'node:assert/strict';
import { assembly, part, Location } from '../src/api';
import { evaluateDoc, evaluatePlaced } from '../src/engine/evaluate';
import { placedBase, placedDoc } from '../src/engine/placedDoc';
import { placementOf } from '../src/engine/placement';
import { instanceLookOf } from '../src/assembly/looks';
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

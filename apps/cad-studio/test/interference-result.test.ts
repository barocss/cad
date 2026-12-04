import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { cylinderPart, rectanglePart, withNode } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, evaluateVolumes } from '@barocss/cad-model/engine/evaluate';
import { bodyKeyFor } from '@barocss/cad-model/engine/ids';
import { checkInterferencePairs } from '../src/app/checkInterference';
import type { VolumeReply } from '../src/engine/client';
import { InterferenceInspector, type InterferenceResult } from '../src/ui/MeasurementInspector';

function setup() {
  let doc = rectanglePart(10, 10, 10);
  for (const x of [5, 12]) {
    const sketch = doc.nodes.length;
    doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [x, 0], max: [x + 10, 10] });
    doc = withNode(doc, { kind: 'extrude', sketch, height: 10 });
  }
  doc = { ...doc, bodies: { b1: { name: 'Repeated' }, b3: { name: 'Repeated' } } };
  const evaluated = evaluateDoc(doc, 1);
  assert.ok(evaluated.ok);
  return { doc, bodies: evaluated.bodies };
}

test('only explicit empty or finite nonnegative volumes can count as checked', async () => {
  const { doc, bodies } = setup();
  const unchanged = structuredClone(doc);
  const fail = { title: 'Refused', hint: 'Unsupported pair', detail: 'No current Boolean', code: 'CAPABILITY', feature: 'n6' };
  const cases: [VolumeReply, string | null][] = [
    [{ ok: false, error: fail }, fail.detail],
    [{ ok: false, error: 'stopped' }, 'The worker stopped.'],
    [{ ok: true, volumes: [] }, 'Intersection output is missing.'],
    [{ ok: true, volumes: [], emptyIntersection: 'other' }, 'Intersection output is missing.'],
    [{ ok: true, volumes: [{ key: 'other', volume: 50 }], emptyIntersection: 'b6' }, null],
    [{ ok: true, volumes: [{ key: 'b6', volume: null }] }, 'Intersection volume is unavailable.'],
    [{ ok: true, volumes: [{ key: 'b6', volume: NaN }] }, 'Intersection volume is invalid.'],
    [{ ok: true, volumes: [{ key: 'b6', volume: Infinity }] }, 'Intersection volume is invalid.'],
    [{ ok: true, volumes: [{ key: 'b6', volume: -1 }] }, 'Intersection volume is invalid.'],
    [{ ok: true, volumes: [{ key: 'b6', volume: 0 }] }, null],
    [{ ok: true, volumes: [{ key: 'b6', volume: 1e-6 }] }, null],
  ];
  for (const [reply, error] of cases) {
    const result = await checkInterferencePairs(doc, bodies.slice(0, 2), async () => reply);
    assert.ok(result);
    assert.deepEqual(result.clashes, []);
    assert.equal(result.pairs, 1);
    assert.equal(result.failures[0]?.error.detail ?? null, error);
    if (reply.ok === false && typeof reply.error !== 'string') assert.deepEqual(result.failures[0].error, fail);
  }
  assert.deepEqual(doc, unchanged);
});

test('aggregation keeps the independently successful pair when another probe refuses', async () => {
  const { doc, bodies } = setup();
  let probes = 0;
  const result = await checkInterferencePairs(doc, bodies, async probe => {
    probes++;
    if (probes === 2) throw new Error('Second probe did not complete');
    return { ok: true, volumes: [{ key: bodyKeyFor(probe.nodes, probe.nodes.length - 1), volume: 500 }] };
  });
  assert.ok(result);
  assert.equal(probes, 2);
  assert.equal(result.pairs, 3);
  assert.deepEqual(result.clashes, [{ a: 'b1', b: 'b3', volume: 500 }]);
  assert.equal(result.failures.length, 1);
  assert.deepEqual([result.failures[0].a, result.failures[0].b], ['b3', 'b5']);
  assert.match(result.failures[0].error.detail, /Second probe did not complete/);
  const markup = (clashes: InterferenceResult) => renderToStaticMarkup(createElement(InterferenceInspector, {
    doc, bodies, clashes, setClashes() {}, setSelection() {},
  }));
  assert.match(markup('busy'), /Checking…/);
  assert.match(markup({ checked: ['b1', 'b3'], pairs: 1, clashes: [], failures: [] }), /No bodies overlap\./);
  const partial = markup(result);
  assert.match(partial, /Interference check incomplete\. 1 pair could not be checked/);
  assert.match(partial, /Repeated \(b1\) ∩ Repeated \(b3\)/);
  assert.match(partial, /500 mm³/);
  assert.match(partial, /Second probe did not complete/);
  assert.doesNotMatch(partial, /No bodies overlap\./);
  assert.match(markup({ checked: ['b1', 'b3'], pairs: 1, clashes: [], failures: result.failures }), /Interference check failed/);
});

test('a retired inspection drops each reply shape and does not submit the next pair', async () => {
  const { doc, bodies } = setup();
  for (const reply of [
    { ok: true, volumes: [{ key: 'b6', volume: 500 }] },
    { ok: true, volumes: [], emptyIntersection: 'b6' },
    { ok: false, error: 'stopped' },
  ] satisfies VolumeReply[]) {
    let current = true, probes = 0;
    let resolve!: (reply: VolumeReply) => void;
    const response = new Promise<VolumeReply>(done => { resolve = done; });
    const pending = checkInterferencePairs(doc, bodies, () => {
      probes++;
      return response;
    }, () => current);
    assert.equal(probes, 1);
    current = false;
    resolve(reply);
    assert.equal(await pending, null);
    assert.equal(probes, 1);
  }
  const obsolete = await checkInterferencePairs(doc, bodies, async () => assert.fail('unexpected probe'), () => false);
  assert.equal(obsolete, null);
});

test('report records tested body keys, hidden inclusion and fixed selection scope', async () => {
 const {doc,bodies}=setup();
 const report=await checkInterferencePairs(doc,bodies,async probe=>({ok:true,volumes:[{key:bodyKeyFor(probe.nodes,probe.nodes.length-1),volume:0}]}));assert.ok(report);
 assert.deepEqual(report.checked,bodies.map(b=>b.key));
 const hidden={...doc,bodies:{...doc.bodies,b3:{name:'Hidden B',hidden:true}}};
 const markup=renderToStaticMarkup(createElement(InterferenceInspector,{doc:hidden,bodies,clashes:{...report,scope:'all'},setClashes(){},setSelection(){}}));
 assert.match(markup,/All base bodies/);assert.match(markup,/Hidden B.*hidden \(included\)/);assert.match(markup,/Changing selection does not rerun/);
 const selected=await checkInterferencePairs(doc,[bodies[0],bodies[2]],async()=>assert.fail('disjoint bounds need no probe'));assert.ok(selected);assert.deepEqual(selected.checked,['b1','b5']);assert.equal(selected.pairs,1);
});

test('native bounds preserve the overlap missed by a rotated cylinder display mesh', async () => {
  const cylinder = withNode(cylinderPart(20, 30), {
    kind: 'rotate', parent: { node: 1, side: 'solid' }, axis: 'z', angle: 2, pivot: [0, 0, 0],
  });
  for (const x of [19.994, 20.01, 19.85]) {
    const sketch = withNode(cylinder, { kind: 'sketch', profile: 'rectangle', min: [x, -5], max: [25, 5] });
    const doc = withNode(sketch, { kind: 'extrude', sketch: sketch.nodes.length - 1, height: 30 });
    const unchanged = structuredClone(doc);
    const evaluated = evaluateDoc(doc, 1, 8, true);
    assert.ok(evaluated.ok);
    // The browser receives bounds via Worker structured clone, not shared object identity.
    const bodies = structuredClone(evaluated.bodies);
    assert.equal(bodies.length, 2);
    if (x === 19.994) assert.ok(bodies[0].mesh.bounds.max[0] < x);
    let probes = 0;
    const volumes = async (probe: typeof doc): Promise<VolumeReply> => {
      probes++;
      return evaluateVolumes(probe, 'probe', probe.nodes.length - 1);
    };
    const result = await checkInterferencePairs(doc, bodies, volumes);
    assert.ok(result);
    assert.equal(result.pairs, 1);
    assert.deepEqual(result.failures, []);
    assert.equal(probes, x < 20 ? 1 : 0);
    if (x < 20) {
      const expected = 30 * (400 * Math.acos(x / 20) - x * Math.sqrt(400 - x * x));
      assert.equal(result.clashes.length, 1);
      assert.ok(Math.abs(result.clashes[0].volume - expected) < 1e-8);
    } else {
      assert.deepEqual(result.clashes, []);
    }
    if (x === 19.994) {
      const fallback = await checkInterferencePairs(doc, [
        { ...bodies[0], nativeBounds: undefined, boundsBasis: 'display mesh' }, bodies[1],
      ], volumes);
      assert.deepEqual(fallback, result);
      assert.equal(probes, 2);
    }
    assert.deepEqual(doc, unchanged);
  }
});

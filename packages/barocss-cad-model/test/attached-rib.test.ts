import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, type CadPartFeature } from '@barocss/cad';
import { part } from '../src/api';
import { commandById } from '../src/app';
import { attachedRibSignature } from '../src/engine/attachedRib';
import { withNode, emptyDoc, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { friendly, friendlyCause } from '../src/engine/errors';
import { evaluateDoc } from '../src/engine/evaluate';
import { toPartDocument } from '../src/engine/part';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';

type Rib = Extract<ModelNode, { kind: 'rib' }>;
function seed(side: 'top' | 'bottom' = 'top'): StudioDoc {
  const doc = part('stock').box({ w: 40, d: 30, h: 10 }).doc, parent = { node: 1, side: 'solid' as const }, face = `n1.${side}`;
  const sig = attachedRibSignature(doc, parent, face, toPartDocument(doc).features);
  return withNode(doc, { kind: 'rib', parent, min: [10, 14, side === 'top' ? 9 : -5], max: [30, 16, side === 'top' ? 15 : 1], sigs: { [face]: sig } });
}
function stockHeight(doc: StudioDoc, height: number): StudioDoc {
  return { ...doc, nodes: doc.nodes.map((node, i) => i === 1 && node.kind === 'extrude' ? { ...node, height } : node) };
}
function outcome(doc: StudioDoc) {
  const result = evaluateCadPart(toPartDocument(doc));
  assert.equal(result.outputs.length, 1);
  const [output] = result.outputs, report = checkBrep(output.brep, { strict: true, pcurveSamples: 33 });
  assert.ok(report.valid, report.issues.join('; ')); assert.equal(output.brep.bodies.length, 1);
  assert.equal(output.brep.bodies[0].kind, 'solid'); assert.ok(output.brep.shells.every(shell => shell.closed));
  return { output, mass: part('measured', doc).mass({ density: 1 }) };
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
function altered(doc: StudioDoc, change: (node: Rib) => void): StudioDoc {
  const result = structuredClone(doc); change(result.nodes[2] as Rib); return result;
}

test('attached Rib: native top and bottom references follow a 10→12 stock edit and retain 200 mm³ of outside material', () => {
  for (const side of ['top', 'bottom'] as const) {
    const original = seed(side), before = structuredClone(original), changed = stockHeight(original, 12);
    const a = outcome(original), b = outcome(changed);
    near(a.mass.volume, 12200); near(b.mass.volume, 14600);
    near(a.mass.centroid[2], side === 'top' ? 62500 / 12200 : 59500 / 12200);
    near(b.mass.centroid[2], side === 'top' ? 89300 / 14600 : 85900 / 14600);
    const rib = toPartDocument(changed).features.at(-1); assert.ok(rib?.kind === 'rib');
    assert.deepEqual(rib.min, [10, 14, side === 'top' ? 11 : -5]);
    assert.deepEqual(rib.max, [30, 16, side === 'top' ? 17 : 1]);
    assert.deepEqual(changed.nodes[2], original.nodes[2], 'authored corners and saved plane stay fixed');
    assert.deepEqual(original, before);
  }
});

test('attached Rib: save and fresh Open retain the source cap and reproduce the changed native result', async () => {
  for (const side of ['top', 'bottom'] as const) {
    const doc = stockHeight(seed(side), 12), before = outcome(doc), opened = await readStudioFile(encodeStudioFile(doc));
    assert.ok('doc' in opened, JSON.stringify(opened)); assert.deepEqual(opened.doc, doc);
    const after = outcome(opened.doc); assert.deepEqual(after.output.brep, before.output.brep); assert.deepEqual(after.mass, before.mass);
  }
});

test('attached Rib: lost identity, reversed source and unsupported XY overhang refuse without altering the recipe', () => {
  const original = seed(), before = structuredClone(original);
  const variants: StudioDoc[] = [stockHeight(original, -12), stockHeight(original, 0), stockHeight(original, .5)];
  const renamed = structuredClone(original); renamed.nodes[1].id = 'n9'; variants.push(renamed);
  const suppressed = structuredClone(original); suppressed.nodes[1].suppressed = true; variants.push(suppressed);
  const unsupported = structuredClone(original), narrow = unsupported.nodes[0]; assert.ok(narrow.kind === 'sketch' && narrow.profile === 'rectangle');
  narrow.min = [15, -45]; narrow.max = [25, 75]; variants.push(unsupported); // Same centroid and area, but the actual trim no longer supports the Rib.
  const shrunkPastRib = structuredClone(original), tiny = shrunkPastRib.nodes[0]; assert.ok(tiny.kind === 'sketch' && tiny.profile === 'rectangle');
  tiny.max = [25, 30]; variants.push(shrunkPastRib); // Rib x=[10,30] genuinely overhangs cap max X=25.
  for (const changed of variants) assert.throws(() => toPartDocument(changed), /Attached Rib:/);
  assert.deepEqual(original, before);
});

test('attached Rib: upstream XY stock resizes survive TNP when rib footprint stays strictly inside cap (Wave 15B / chain08)', () => {
  const original = seed('top');
  // Widening stock X from 40 -> 50 keeps rib [10,30]x[14,16] strictly supported
  const widened = structuredClone(original);
  assert.ok(widened.nodes[0].kind === 'sketch' && widened.nodes[0].profile === 'rectangle');
  widened.nodes[0].max[0] = 50;
  near(outcome(widened).mass.volume, 50 * 30 * 10 + 20 * 2 * 5);

  // Full chain08: Extrude -> Rib -> Hole -> Fillet -> Chamfer across nominal, +20%, -15%, and genuine overhang refusal
  const XY_PLANE = { origin: [0, 0, 0] as const, normal: [0, 0, 1] as const, xAxis: [1, 0, 0] as const };
  let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40], plane: XY_PLANE });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 14 });
  const run = (doc: StudioDoc, id: string, sel: { faces: { body: number; face: number }[]; edges: { body: number; edge: number }[]; bodies: number[] }, overrides: Record<string, unknown>) => {
    const ev = evaluateDoc(doc, 0);
    assert.ok(ev.ok, ev.ok ? '' : ev.error.detail);
    const cmd = commandById(id)!;
    const ctx = { doc, bodies: ev.bodies, selection: sel };
    assert.ok(cmd.available(ctx).ok);
    const vals = { ...(cmd.defaults ? cmd.defaults(ctx) : {}), ...overrides };
    return cmd.build(ctx, vals);
  };
  let ev = evaluateDoc(d, 0); assert.ok(ev.ok);
  const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal?.[2] > 0.9);
  d = run(d, 'rib', { faces: [{ body: 0, face: topFace }], edges: [], bodies: [] }, { length: 30, width: 4, height: 10, x: 30, y: 20 });
  ev = evaluateDoc(d, 0); assert.ok(ev.ok);
  const plateTop = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal?.[2] > 0.9 && Math.abs((f.centroid?.[2] ?? 0) - 14) < 1);
  d = run(d, 'hole', { faces: [{ body: 0, face: plateTop }], edges: [], bodies: [] }, { d: 8, x: 12, y: 20, through: true });
  ev = evaluateDoc(d, 0); assert.ok(ev.ok);
  const botEdge = ev.bodies[0].mesh.edges.findIndex(e => e.straight && e.a && e.b && Math.abs(e.a[2]) < 1e-3 && Math.abs(e.b[2]) < 1e-3);
  d = run(d, 'fillet', { faces: [], edges: [{ body: 0, edge: botEdge }], bodies: [] }, { r: 2 });
  ev = evaluateDoc(d, 0); assert.ok(ev.ok);
  const topEdge = ev.bodies[0].mesh.edges.findIndex(e => e.straight && e.a && e.b && e.a[2] > 23 && e.b[2] > 23);
  d = run(d, 'chamfer', { faces: [], edges: [{ body: 0, edge: topEdge }], bodies: [] }, { d: 1 });

  for (const factor of [1, 1.2, 0.85]) {
    const mutated = structuredClone(d);
    assert.ok(mutated.nodes[0].kind === 'sketch' && mutated.nodes[0].profile === 'rectangle');
    assert.ok(mutated.nodes[1].kind === 'extrude');
    mutated.nodes[0].max = [60 * factor, 40 * factor];
    mutated.nodes[1].height = 14 * factor;
    const res = evaluateDoc(mutated, 0);
    assert.ok(res.ok, `factor ${factor} failed: ${res.ok ? '' : res.error.detail}`);
    assert.equal(res.bodies.length, 1);
    const out = outcome(mutated);
    assert.ok(out.mass.volume > 0);
  }

  // Genuine overhang: shrinking stock max X to 40 (< rib max X=45) must still refuse
  const overhang = structuredClone(d);
  assert.ok(overhang.nodes[0].kind === 'sketch' && overhang.nodes[0].profile === 'rectangle');
  overhang.nodes[0].max = [40, 40];
  const overhangEval = evaluateDoc(overhang, 0);
  assert.equal(overhangEval.ok, false);
  assert.equal(overhangEval.error.code, 'BAD_REFERENCE');
  assert.match(overhangEval.error.detail, /Attached Rib:/);
});

test('error detail hygiene: friendly() and friendlyCause() never produce empty detail or "GEOMETRY undefined"', () => {
  for (const msg of ['', '   ', 'n2: ', 'undefined']) {
    const fe = friendly(msg, 'GEOMETRY');
    assert.equal(fe.code, 'GEOMETRY');
    assert.ok(fe.detail.length > 0 && !fe.detail.includes('undefined'), `bad detail: ${fe.detail}`);
  }
  const bareErr = Object.assign(new Error(''), { code: 'GEOMETRY' });
  const fromCause = friendlyCause(bareErr);
  assert.equal(fromCause.code, 'GEOMETRY');
  assert.ok(fromCause.detail.length > 0 && !fromCause.detail.includes('undefined'), `bad cause detail: ${fromCause.detail}`);
});

test('attached Rib: invalid anchors, zero overlap, missing exterior and unsupported positions never fall back to absolute Rib', () => {
  const doc = seed();
  const changes: ((node: Rib) => void)[] = [
    node => { node.sigs = {}; },
    node => { node.sigs!['n1.side0'] = node.sigs!['n1.top']; delete node.sigs!['n1.top']; },
    node => { node.sigs!['n1.top'].d = [0, 0, -1]; },
    node => { node.sigs!['n1.top'].p[2] = NaN; },
    node => { node.min[2] = 10; },
    node => { node.max[2] = 10; },
    node => { node.min[0] = 50; node.max[0] = 70; },
    node => { node.rematched = { 'n1.bottom': 'n1.top' }; },
  ];
  for (const change of changes) assert.throws(() => toPartDocument(altered(doc, change)), /Attached Rib:/);
});

test('attached Rib: legacy absolute ribs and suppressed attachments preserve existing lowering', () => {
  const attached = seed(), legacy = structuredClone(attached); delete legacy.nodes[2].sigs;
  const lower = toPartDocument(stockHeight(legacy, 12)).features.at(-1); assert.ok(lower?.kind === 'rib');
  assert.deepEqual(lower.min, [10, 14, 9]); assert.deepEqual(lower.max, [30, 16, 15]);
  near(outcome(stockHeight(legacy, 12)).mass.volume, 14520);
  const suppressed = structuredClone(attached); suppressed.nodes[2].suppressed = true; suppressed.nodes[2].sigs = {};
  near(outcome(stockHeight(suppressed, 12)).mass.volume, 14400);
});

test('attached Rib: UI native cap metadata obeys policy while its exact saved plane Z remains unchanged', () => {
  const doc = seed(), node = doc.nodes[2] as Rib, sig = node.sigs!['n1.top'];
  assert.deepEqual(sig, { k: 'plane', p: [20, 15, 10], d: [0, 0, 1], s: 1200 });
  const ui = altered(doc, node => { node.sigs!['n1.top'].p[0] += 1e-9; node.sigs!['n1.top'].s += 1e-9; });
  near(outcome(stockHeight(ui, 12)).mass.volume, 14600);
  const features = toPartDocument(stockHeight(ui, 12)).features;
  assert.ok(features.at(-1)?.kind === 'rib');
  assert.equal((features.at(-1) as Extract<CadPartFeature, { kind: 'rib' }>).min[2], 11);
  assert.equal((ui.nodes[2] as Rib).sigs!['n1.top'].p[2], 10);
});


test('attached Rib: a named stock thickness remains live without rewriting authored Rib coordinates', () => {
  for (const side of ['top', 'bottom'] as const) {
    const original = seed(side), stock = original.nodes[1]; assert.ok(stock.kind === 'extrude');
    original.parameters = { StockThickness: 10 }; stock.height = { parameter: 'StockThickness' };
    const changed = { ...original, parameters: { StockThickness: 12 } };
    near(outcome(original).mass.volume, 12200); near(outcome(changed).mass.volume, 14600);
    assert.deepEqual(changed.nodes[2], original.nodes[2]);
  }
});

test('#5372: Rib attached to open-top shell inner floor binds to floor Z=2.5 (not top Z=28) and tracks shell thickness edits', () => {
  const XY_PLANE = { origin: [0, 0, 0] as const, normal: [0, 0, 1] as const, xAxis: [1, 0, 0] as const };
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60], plane: XY_PLANE });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 28 });
  doc = withNode(doc, { kind: 'shell', parent: { node: 1, side: 'solid' }, open: ['n1.top'], thickness: 2.5 });

  const shellEval = evaluateDoc(doc, 0);
  assert.ok(shellEval.ok, shellEval.ok ? '' : shellEval.error.detail);
  const shellVol = shellEval.bodies[0].volume!;
  // Locate the inner floor face (normal +Z, centroid Z = 2.5)
  const floorFaceIdx = shellEval.bodies[0].mesh.faces.findIndex(
    f => f.kind === 'plane' && f.normal[2] > 0.99 && Math.abs(f.centroid[2] - 2.5) < 0.05,
  );
  assert.ok(floorFaceIdx >= 0, 'expected to find shell inner floor face at Z=2.5');

  const ribCmd = commandById('rib')!;
  const ctx = {
    doc,
    bodies: shellEval.bodies,
    selection: { faces: [{ body: 0, face: floorFaceIdx }], edges: [], bodies: [] },
  };
  assert.equal(ribCmd.available(ctx).ok, true, 'Rib command must be available on shell inner floor face');
  const stepText = ribCmd.steps!(ctx)[0]?.text ?? '';
  assert.ok(!stepText.includes('n1.top'), `Rib must bind to shell floor, not n1.top (got "${stepText}")`);

  const defaults = ribCmd.defaults!(ctx);
  const withRib = ribCmd.build(ctx, { ...defaults, length: 20, width: 2, height: 5, x: 40, y: 30 });
  const ribEval = evaluateDoc(withRib, 0);
  assert.ok(ribEval.ok, ribEval.ok ? '' : ribEval.error.detail);
  const maxZ = ribEval.bodies[0].mesh.bounds.max[2];
  assert.ok(Math.abs(maxZ - 28) < 1e-6, `Rib on shell floor must stay inside housing (maxZ=28), got ${maxZ}`);
  // Added volume must be exact 20 * 2 * 5 = 200 mm³
  near(ribEval.bodies[0].volume!, shellVol + 200);
  const res = outcome(withRib);
  near(res.mass.volume, shellVol + 200);

  // Parametric update: changing shell wall thickness from 2.5 -> 3.5 mm moves rib floor attachment to Z=3.5 -> [2.5, 8.5]
  const thicker = structuredClone(withRib);
  assert.ok(thicker.nodes[2].kind === 'shell');
  thicker.nodes[2].thickness = 3.5;
  const thickerEval = evaluateDoc(thicker, 0);
  assert.ok(thickerEval.ok, thickerEval.ok ? '' : thickerEval.error.detail);
  assert.ok(Math.abs(thickerEval.bodies[0].mesh.bounds.max[2] - 28) < 1e-6, 'maxZ must remain 28 after shell thickness edit');
  const loweredRib = toPartDocument(thicker).features.at(-1);
  assert.ok(loweredRib?.kind === 'rib');
  assert.ok(Math.abs((loweredRib.min as number[])[2] - 2.5) < 1e-6 && Math.abs((loweredRib.max as number[])[2] - 8.5) < 1e-6);

  // #5429: normal-axis safe max on 80x60x28 housing inner floor (Z=2.5, +Z normal) must be 25.5 mm (NOT 80 mm X span)
  const heightField = ribCmd.fields(ctx, defaults).find(f => f.key === 'height');
  assert.equal(heightField?.max, 25.5, `expected height field max=25.5 along +Z normal, got ${heightField?.max}`);
  assert.throws(
    () => ribCmd.build(ctx, { ...defaults, length: 20, width: 2, height: 100, x: 40, y: 30 }),
    (err: unknown) => {
      const e = err as { code?: string; message?: string; details?: { safeMax?: number } };
      return e.code === 'VALUE' && e.details?.safeMax === 25.5 && /25\.5/.test(e.message ?? '');
    },
  );
});

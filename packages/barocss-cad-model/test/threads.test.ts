import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, featureLabel, rectanglePart, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { editFields } from '../src/app/editFields';
import { commands, type Ctx } from '../src/app/commands';
import { threadLines, threadsOf } from '../src/app/threads';
import { SAMPLE_SIZES, withSampleRows } from './person-file';

const bodiesOf = (doc: StudioDoc): BodyResult[] => { const r = evaluateDoc(doc, 1); assert.ok(r.ok, r.ok ? '' : r.error.title + ' ' + r.error.hint); return r.bodies; };
/** Ring count and radius range of the segments (32 per ring), about the axis through (cx, cy) along Z. */
function rings(lines: number[], cx: number, cy: number) {
  const r: number[] = [], z = new Set<number>();
  for (let i = 0; i < lines.length; i += 3) { r.push(Math.hypot(lines[i] - cx, lines[i + 1] - cy)); z.add(Math.round(lines[i + 2] * 1000)); }
  return { count: lines.length / 6 / 32, rMin: Math.min(...r), rMax: Math.max(...r), levels: z.size };
}

test('a tapped hole carries rings a pitch apart just inside its drill; a plain hole none', () => {
  const plate = rectanglePart(32, 32, 8), at = plate.nodes.length;
  const tapped = withNode(plate, { kind: 'hole', parent: { node: at - 1, side: 'solid' }, center: [10, 16], radius: 2.5, thread: 'M6×1' });
  const [b] = bodiesOf(tapped), t = rings(threadLines(threadsOf(tapped.nodes, SAMPLE_SIZES), b.mesh), 10, 16);
  assert.equal(t.count, 8, '8 mm of M6×1'); assert.ok(t.rMin > 2.4 && t.rMax < 2.5, `${t.rMin}–${t.rMax}`);
  const plain = withNode(plate, { kind: 'hole', parent: { node: at - 1, side: 'solid' }, center: [10, 16], radius: 2.5 });
  assert.equal(threadLines(threadsOf(plain.nodes, SAMPLE_SIZES), bodiesOf(plain)[0].mesh).length, 0);
});

test('a bolt’s shank has rings just outside it, its nut just inside its bore; the washer none', () => {
  const f = commands.find(c => c.id === 'fastener')!, ctx: Ctx = { doc: withSampleRows(emptyDoc()), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const doc = f.build!(ctx, { ...f.defaults!(ctx), kind: 'hex-bolt', size: 'M8', length: '30', joint: 'nut', grip: 10, x: 0, y: 0, z: 0 });
  const t = threadsOf(doc.nodes, SAMPLE_SIZES), bodies = bodiesOf(doc);
  const byName = (name: string) => bodies.find(b => (doc.bodies?.[b.key]?.name ?? '').startsWith(name));
  const bolt = bodies.find(b => !doc.bodies?.[b.key]?.name)!;
  const shank = rings(threadLines(t, bolt.mesh), 0, 0);
  assert.equal(shank.count, 24, '30 mm at 1.25 pitch'); assert.ok(shank.rMin > 4 && shank.rMax < 4.1);
  const nut = rings(threadLines(t, byName('Nut')!.mesh), 0, 0);
  assert.ok(nut.count >= 5 && nut.rMax < 4, `${nut.count} rings, r ≤ ${nut.rMax}`);
  assert.equal(threadLines(t, byName('Washer')!.mesh).length, 0);
});

test('native bolt and nut ModelNodes evaluate across hex/socket/button × smooth/helical, support editFields/labels, and refuse bad inputs', () => {
  const cases: readonly { node: ModelNode; label: RegExp; checkHelix?: boolean }[] = [
    { node: { kind: 'bolt', size: 'M6', length: 16, head: 'hex', modelled: true }, label: /Bolt M6 hex × 16 \(modelled\)/, checkHelix: true },
    { node: { kind: 'bolt', size: 'M6', length: 16, head: 'socket', modelled: true, center: [5, -3], from: 4, rotation: 30 }, label: /Bolt M6 socket × 16 \(modelled\)/ },
    { node: { kind: 'bolt', size: 'M8', length: 18, head: 'button', modelled: true }, label: /Bolt M8 button × 18 \(modelled\)/ },
    { node: { kind: 'bolt', size: 'M6', length: 16, head: 'socket', modelled: false }, label: /Bolt M6 socket × 16$/ },
    { node: { kind: 'nut', size: 'M6', modelled: true, rotation: 15 }, label: /Nut M6 \(modelled\)/ },
    { node: { kind: 'nut', size: 'M6', modelled: false }, label: /Nut M6$/ },
  ];
  for (const tc of cases) {
    const doc = withNode(emptyDoc(), tc.node);
    assert.match(featureLabel(tc.node, 0, doc.nodes), tc.label);
    const fields = editFields(doc.nodes, 0);
    assert.ok(fields.some(f => f.key === 'size') && fields.some(f => f.key === 'modelled'));
    if (tc.node.kind === 'bolt') assert.ok(fields.some(f => f.key === 'head') && fields.some(f => f.key === 'length'));
    const res = evaluateDoc(doc, 1);
    assert.equal(res.ok, true, `${JSON.stringify(tc.node)}: ${res.ok ? '' : res.error.detail}`);
    if (!res.ok) continue;
    assert.equal(res.bodies.length, 1);
    assert.ok((res.bodies[0].volume ?? 0) > 0);
  }
  const smoothSocket = evaluateDoc(withNode(emptyDoc(), { kind: 'bolt', size: 'M6', length: 16, head: 'socket', modelled: false }), 1);
  const helixSocket = evaluateDoc(withNode(emptyDoc(), { kind: 'bolt', size: 'M6', length: 16, head: 'socket', modelled: true }), 1);
  assert.ok(smoothSocket.ok && helixSocket.ok);
  assert.ok(helixSocket.bodies[0].volume! < smoothSocket.bodies[0].volume!, 'helical thread groove reduces shank volume vs nominal cylinder');

  for (const bad of [
    { kind: 'bolt' as const, size: 'M99', length: 16 },
    { kind: 'bolt' as const, size: 'M6', length: NaN },
    { kind: 'bolt' as const, size: 'M6', length: 0 },
    { kind: 'nut' as const, size: 'M7', from: Infinity },
  ]) {
    const res = evaluateDoc(withNode(emptyDoc(), bad), 1);
    assert.equal(res.ok, false, `expected refusal for ${JSON.stringify(bad)}`);
  }
});

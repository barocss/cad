import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc.ts';
import { evaluatePart } from '../src/engine/evaluate.ts';
import { printability } from '../src/print/rules.ts';
import { applyDfmFixProposal, extractDfmSpatialPins, previewDfmFixDiff } from '../src/print/dfmPins.ts';
import { withLook } from '../src/app/bodyLook.ts';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

test('#1541 extractDfmSpatialPins & previewDfmFixDiff detect thin shell wall and auto-fix it in one click', async () => {
  // FDM minWall is 0.8 mm (recommended 1.2 mm). Build a 20x20x10 box shelled to 0.5 mm -> wall fails!
  let doc: StudioDoc = { ...emptyDoc(), process: 'fdm' };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  const preShell = await evaluate(doc);
  assert.ok(preShell.ok);
  const topFace = preShell.bodies[0].mesh.faces.find(f => f.normal[2] > 0.9)!;
  assert.ok(topFace);
  doc = withNode(doc, { kind: 'shell', parent: { node: 1, side: 'solid' }, open: [topFace.name], thickness: 0.5 });

  const evalRes = await evaluate(doc);
  assert.ok(evalRes.ok);
  const report = await printability(doc, evalRes.bodies, evaluate);
  const pins = extractDfmSpatialPins(doc, evalRes.bodies, report);

  const wallPin = pins.find(p => p.ruleId === 'wall');
  assert.ok(wallPin, 'expected thin-wall 3D spatial pin');
  assert.equal(wallPin.category, 'thin-wall');
  assert.equal(wallPin.severity, 'fail');
  assert.equal(wallPin.position.length, 3);
  assert.ok(wallPin.position.every(Number.isFinite));

  const shellFix = wallPin.fixes.find(f => f.kind === 'increase-shell-thickness');
  assert.ok(shellFix, 'expected one-click increase-shell-thickness fix proposal');
  assert.ok((shellFix.targetValueMM ?? 0) >= 0.8);

  const diff = await previewDfmFixDiff(doc, evalRes.bodies, report, shellFix, evaluate);
  assert.equal(diff.ok, true, diff.reason);
  assert.ok(diff.resolvedRuleIds.includes('wall'), `expected wall rule to resolve, got ${JSON.stringify(diff.resolvedRuleIds)}`);
  assert.ok((diff.afterFailCount ?? 99) < diff.beforeFailCount);
  assert.ok((diff.volumeDeltaMM3 ?? 0) > 0, 'thickening shell wall must increase solid volume');
});

test('#1541 extractDfmSpatialPins & previewDfmFixDiff detect undersized hole and widen it in one click', async () => {
  // FDM minHoleMM is typically 2.0 mm -> 1.0 mm diameter (radius 0.5 mm) fails hole rule!
  let doc: StudioDoc = { ...emptyDoc(), process: 'fdm' };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 8 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 10], radius: 0.5 });

  const evalRes = await evaluate(doc);
  assert.ok(evalRes.ok);
  const report = await printability(doc, evalRes.bodies, evaluate);
  const pins = extractDfmSpatialPins(doc, evalRes.bodies, report);

  const holePin = pins.find(p => p.ruleId === 'hole');
  assert.ok(holePin, 'expected small-hole 3D spatial pin');
  assert.equal(holePin.category, 'small-hole');
  assert.equal(holePin.severity, 'fail');

  const holeFix = holePin.fixes.find(f => f.kind === 'widen-hole-diameter');
  assert.ok(holeFix, 'expected one-click widen-hole-diameter fix proposal');

  const diff = await previewDfmFixDiff(doc, evalRes.bodies, report, holeFix, evaluate);
  assert.equal(diff.ok, true, diff.reason);
  assert.ok(diff.resolvedRuleIds.includes('hole'), `expected hole rule to resolve, got ${JSON.stringify(diff.resolvedRuleIds)}`);
  assert.ok((diff.volumeDeltaMM3 ?? 0) < 0, 'widening a through-hole must reduce solid volume');
});

test('#1541 extractDfmSpatialPins emits per-region undercut pins and refuses auto-applying advisory side-action', async () => {
  let doc: StudioDoc = { ...emptyDoc(), process: 'injection' };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  const evalRes = await evaluate(doc);
  assert.ok(evalRes.ok);

  const syntheticReport = {
    process: 'injection',
    direction: [0, 0, 1] as const,
    rules: [
      { id: 'undercut', level: 'feasible' as const, status: 'warn' as const, message: '1 undercut region', value: 12.5, unit: 'mm²', entities: ['n1.side0'] },
    ],
    mould: {
      finish: 'spi-b2',
      draftMin: 1,
      draftRecommended: 2,
      bodies: [],
      undercuts: [
        { body: evalRes.bodies[0].key, faces: ['n1.side0'], area: 12.5, centroid: [5, 10, 4] as const, side_action: [1, 0, 0] as const, best_share: 1 },
      ],
    },
  };

  const pins = extractDfmSpatialPins(doc, evalRes.bodies, syntheticReport);
  assert.equal(pins.length, 1);
  assert.equal(pins[0].category, 'undercut');
  assert.deepEqual(pins[0].position, [5, 10, 4]);
  assert.equal(pins[0].fixes.length, 1);
  assert.equal(pins[0].fixes[0].kind, 'side-action-core');
  assert.equal(pins[0].fixes[0].advisoryOnly, true);

  const applied = applyDfmFixProposal(doc, pins[0].fixes[0]);
  assert.equal(applied.ok, false);
});

test('#1541 stale widen-hole proposal is refused on a newer revision where the hole is already wider', async () => {
  let doc: StudioDoc = { ...emptyDoc(), process: 'fdm' };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 8 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 10], radius: 0.5 });

  const eval1 = await evaluate(doc);
  assert.ok(eval1.ok);
  const report1 = await printability(doc, eval1.bodies, evaluate);
  const pins1 = extractDfmSpatialPins(doc, eval1.bodies, report1);
  const holeFix = pins1.find(p => p.ruleId === 'hole')?.fixes.find(f => f.kind === 'widen-hole-diameter');
  assert.ok(holeFix, 'expected fresh widen-hole proposal on Ø1 mm hole');

  // Next revision: user widens hole manually to Ø4 mm (radius = 2 mm)
  const doc2: StudioDoc = {
    ...doc,
    nodes: doc.nodes.map((n, i) => (i === 2 && n.kind === 'hole' ? { ...n, radius: 2 } : n)),
  };
  const eval2 = await evaluate(doc2);
  assert.ok(eval2.ok);
  const report2 = await printability(doc2, eval2.bodies, evaluate);

  const staleDiff = await previewDfmFixDiff(doc2, eval2.bodies, report2, holeFix, evaluate);
  assert.equal(staleDiff.ok, false, 'stale widen-hole proposal must refuse instead of shrinking Ø4 -> Ø2');
  assert.equal(staleDiff.nextDoc, undefined);
  assert.match(staleDiff.reason ?? '', /stale/i);
});

test('#1541 two-body ABS injection wall-material thick-only warning targets only the offending shell and reduces thickness', async () => {
  let doc: StudioDoc = { ...emptyDoc(), process: 'injection' };
  // Body 1 (60x40x25 box)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 25 });
  const pre1 = await evaluate(doc);
  assert.ok(pre1.ok);
  const top1 = pre1.bodies[0].mesh.faces.find(f => f.normal[2] > 0.9)!;
  assert.ok(top1);
  doc = withNode(doc, { kind: 'shell', parent: { node: 1, side: 'solid' }, open: [top1.name], thickness: 4.2 });

  // Body 2 (60x40x25 box, 80 mm away)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [140, 0], max: [200, 40] });
  doc = withNode(doc, { kind: 'extrude', sketch: 3, height: 25 });
  const pre2 = await evaluate(doc);
  assert.ok(pre2.ok);
  const body2 = pre2.bodies.find(b => b.ref?.node === 4)!;
  const top2 = body2.mesh.faces.find(f => f.normal[2] > 0.9)!;
  assert.ok(top2);
  doc = withNode(doc, { kind: 'shell', parent: { node: 4, side: 'solid' }, open: [top2.name], thickness: 2.1 });
  doc = {
    ...doc,
    outputs: {
      b2: { node: 2, side: 'solid' },
      b5: { node: 5, side: 'solid' },
    },
  };
  const evalKeys = await evaluate(doc);
  assert.ok(evalKeys.ok);
  for (const b of evalKeys.bodies) doc = withLook(doc, b, { material: 'abs' });

  const evalRes = await evaluate(doc);
  assert.ok(evalRes.ok);
  const report = await printability(doc, evalRes.bodies, evaluate);
  const pins = extractDfmSpatialPins(doc, evalRes.bodies, report);
  const wallPin = pins.find(p => p.ruleId === 'wall-material');
  assert.ok(wallPin, `expected wall-material pin, got rules=${JSON.stringify(report.rules.filter(r => r.id.startsWith('wall')))}`);
  assert.equal(wallPin.fixes.some(f => f.kind === 'increase-shell-thickness'), false, 'must not offer thickness increase for thick-only warning');
  const thinFix = wallPin.fixes.find(f => f.kind === 'decrease-shell-thickness');
  assert.ok(thinFix, 'expected decrease-shell-thickness fix on offending body');
  assert.equal(thinFix.nodeIndex, 2, 'must target offending shell node 2, not healthy node 5');
  assert.ok((thinFix.targetValueMM ?? 99) <= 3.556, 'reduced thickness must stay within ABS upper bound');

  const diff = await previewDfmFixDiff(doc, evalRes.bodies, report, thinFix, evaluate);
  assert.equal(diff.ok, true, diff.reason);
  assert.ok(diff.resolvedRuleIds.includes('wall-material'), `expected wall-material to resolve, got ${JSON.stringify(diff.resolvedRuleIds)}`);
  assert.deepEqual(diff.newlyAffectedEntities, [], 'must not introduce warnings on the healthy body');
  // Healthy shell node 5 must remain untouched at 2.1 mm
  const node5 = diff.nextDoc?.nodes[5];
  assert.ok(node5 && node5.kind === 'shell' && node5.thickness === 2.1);
});

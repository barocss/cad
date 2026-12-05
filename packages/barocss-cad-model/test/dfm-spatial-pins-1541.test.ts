import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc.ts';
import { evaluatePart } from '../src/engine/evaluate.ts';
import { printability } from '../src/print/rules.ts';
import { applyDfmFixProposal, extractDfmSpatialPins, previewDfmFixDiff } from '../src/print/dfmPins.ts';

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

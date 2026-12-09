import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { starterDoc } from '@barocss/cad-model/doc';
import { hasDocBatchFastenerScope, hasDocHingeCableRoute } from '@barocss/cad-model/assembly';
import { extractDocSleeveMating } from '@barocss/cad-model/mfg';
import { listDocRigidBlocks } from '@barocss/cad-model/sketch';
import {
  buildBatchFastenerDemoDoc,
  buildFitCouponDemoDoc,
  buildHingeCableDemoDoc,
  buildRigidBlockDemoDoc,
} from '../src/app/kernelLabDemos.ts';
import { BatchFastenerPanel } from '../src/ui/BatchFastenerPanel.tsx';
import { BooleanContactPanel } from '../src/ui/BooleanContactPanel.tsx';
import { CertifiedPredicatesPanel } from '../src/ui/CertifiedPredicatesPanel.tsx';
import { DirectManipulationPanel } from '../src/ui/DirectManipulationPanel.tsx';
import { ExactThickenPanel } from '../src/ui/ExactThickenPanel.tsx';
import { FitCouponPanel } from '../src/ui/FitCouponPanel.tsx';
import { HingeCablePanel } from '../src/ui/HingeCablePanel.tsx';
import { KernelThroughputPanel } from '../src/ui/KernelThroughputPanel.tsx';
import { NonManifoldBooleanPanel } from '../src/ui/NonManifoldBooleanPanel.tsx';
import { NurbsSurfaceJoinPanel } from '../src/ui/NurbsSurfaceJoinPanel.tsx';
import { ProfileSimilarityPanel } from '../src/ui/ProfileSimilarityPanel.tsx';
import { RigidBlockPanel } from '../src/ui/RigidBlockPanel.tsx';
import { SmoothScrewPanel } from '../src/ui/SmoothScrewPanel.tsx';
import { StepNamedUcsPanel } from '../src/ui/StepNamedUcsPanel.tsx';

const FIXTURE_PANELS = [
  ['NurbsSurfaceJoinPanel', NurbsSurfaceJoinPanel],
  ['DirectManipulationPanel', DirectManipulationPanel],
  ['BooleanContactPanel', BooleanContactPanel],
  ['CertifiedPredicatesPanel', CertifiedPredicatesPanel],
  ['ExactThickenPanel', ExactThickenPanel],
  ['KernelThroughputPanel', KernelThroughputPanel],
  ['NonManifoldBooleanPanel', NonManifoldBooleanPanel],
  ['ProfileSimilarityPanel', ProfileSimilarityPanel],
  ['SmoothScrewPanel', SmoothScrewPanel],
  ['StepNamedUcsPanel', StepNamedUcsPanel],
  ['FitCouponPanel', FitCouponPanel],
  ['HingeCablePanel', HingeCablePanel],
  ['RigidBlockPanel', RigidBlockPanel],
  ['BatchFastenerPanel', BatchFastenerPanel],
] as const;

test('all 14 fixture-gated Kernel verification lab panels render a Load Demo launcher on a normal part', () => {
  const doc = starterDoc();
  const noop = () => {};
  for (const [name, Panel] of FIXTURE_PANELS) {
    const html = renderToStaticMarkup(createElement(Panel, { doc, onCommit: noop }));
    assert.ok(html.length > 0, `${name} should render a launcher card instead of returning null`);
    assert.match(html, /Load .* demo/, `${name} should render a one-click Load demo button`);
  }
});

test('#2247 kernelLabDemos fixtures satisfy each panel activation predicate', () => {
  assert.ok(extractDocSleeveMating(buildFitCouponDemoDoc()), 'FitCoupon demo must extract sleeve mating');
  assert.equal(hasDocHingeCableRoute(buildHingeCableDemoDoc()), true, 'HingeCable demo must satisfy route check');
  assert.equal(listDocRigidBlocks(buildRigidBlockDemoDoc()).length, 1, 'RigidBlock demo must include 1 rigid block');
  assert.equal(hasDocBatchFastenerScope(buildBatchFastenerDemoDoc()), true, 'BatchFastener demo must satisfy scope check');
});

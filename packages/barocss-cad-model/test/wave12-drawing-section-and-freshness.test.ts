import test from 'node:test';
import assert from 'node:assert/strict';
import { brepsFor, evaluatePart } from '../src/engine/evaluate';
import { rectanglePart, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { withLook } from '../src/app/bodies';
import {
  READS,
  clearanceResult,
  displayOf,
  feaResult,
  freshnessOf,
  inputFreshnessOf,
  interferenceResult,
  passes,
  summaryOf,
} from '../src/app';
import {
  autoDimensions,
  autoLayout,
  buildSheet,
  defaultDrawing,
  drawingIssues,
  issueContext,
  layoutSheet,
  projectViews,
  relayoutAutoDimensionsForScale,
  sectionCutLevels,
  sectionExtents,
  sectionsOf,
  type DrawingSettings,
  type SheetSection,
} from '../src/drawing';
import { holeCallout, holeCalloutOwner } from '../src/drawing/callout';
import { sectionOf } from '../src/drawing/section';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

function makeShelledBox40x40x24(): StudioDoc {
  const base = rectanglePart(40, 40, 24);
  return withNode(base, {
    kind: 'shell',
    parent: { node: 1, side: 'solid' },
    openFaces: ['n1.top'],
    thickness: 2,
  } as ModelNode);
}

function buildSheetSections(doc: StudioDoc, settings: DrawingSettings): SheetSection[] {
  const out: SheetSection[] = [];
  for (const s of sectionsOf(settings)) {
    const r = sectionOf(doc, s.at, settings.orientation ?? 'y-', s.view, undefined, s.dir, !!s.removed || !!s.revolved);
    assert.ok(r.ok, 'error' in r ? r.error : 'section failed');
    out.push({
      ...s,
      projection: r.projection,
      rings: r.rings,
      ringBodies: r.ringBodies,
      ...(r.circleHatch ? { circleHatch: r.circleHatch } : {}),
    });
  }
  return out;
}

test('#1149 40x40x24 + Shell 2mm + Section A-A attributes cut-interior levels to section:A, preserves 1:2 / 1:1 scale, and survives Custom <-> Auto scale round-trip with 0 issues', () => {
  const doc = makeShelledBox40x40x24();
  const b = brepsFor(doc);
  assert.ok('breps' in b, JSON.stringify(b));
  const pv = projectViews(b.breps, b.prefixes);
  assert.ok(pv.ok);
  const views = pv.views;
  const callout = (edge: string) => holeCallout(doc.nodes, edge);
  const locationOwner = (edge: string) => holeCalloutOwner(doc.nodes, edge);

  for (const [cutView, cutAt] of [['front', 20], ['top', -12]] as const) {
    const baseSettings: DrawingSettings = {
      ...defaultDrawing(),
      sections: [{ id: 'A', view: cutView, at: cutAt }],
    };
    const sections = buildSheetSections(doc, baseSettings);
    assert.equal(sections.length, 1);

    // Cut edges exist on section:A
    const cutH = sectionCutLevels(sections[0].projection, 0);
    const cutV = sectionCutLevels(sections[0].projection, 1);
    assert.ok(cutH.length >= 2 || cutV.length >= 2, `expected interior section cut levels for ${cutView}`);

    // Run full autoLayout (which runs Auto-dimension + iterative room/scale fitting)
    const fitted = autoLayout({
      views,
      settings: baseSettings,
      sections,
      callout,
      locationOwner,
      meta: { title: 'ShellBox', date: '2026-12-21' },
    });

    // Section A-A must receive its own interior dimensions instead of dumping all 7 onto TOP/FRONT
    const sectionDims = fitted.settings.dimensions.filter(d => d.view === 'section:A');
    assert.ok(sectionDims.length >= 3, `expected >= 3 dimensions attributed to section:A (got ${sectionDims.length})`);

    // Auto-layout must NOT collapse to 1:5 (0.2) on 40x40x24 + Section A-A
    assert.ok(
      fitted.report.scale >= 0.5,
      `expected auto scale >= 0.5 (1:2 or 1:1) for ${cutView}, got ${fitted.report.scale}`,
    );
    assert.deepEqual(fitted.report.left, [], `expected 0 remaining issues on ${cutView} autoLayout`);

    const ctxAuto = issueContext({
      views,
      settings: fitted.settings,
      sections,
      callout,
      locationOwner,
      meta: { title: 'ShellBox', date: '2026-12-21' },
    });
    const autoTextsOnSection = ctxAuto.sheet.dimensions
      .filter(d => d.dim.view === 'section:A' && d.ok)
      .map(d => (d.ok ? d.text : ''));
    assert.ok(autoTextsOnSection.includes('2'), `section:A should dimension 2 mm wall (${autoTextsOnSection.join(', ')})`);
    assert.ok(autoTextsOnSection.includes('38'), `section:A should dimension 38 mm cavity (${autoTextsOnSection.join(', ')})`);
    assert.deepEqual(drawingIssues(ctxAuto), [], `expected 0 drawing issues on ${cutView} auto layout`);

    // Toggle scale to Custom 1:5 (0.2) and back to Auto via relayoutAutoDimensionsForScale
    const customScale = 0.2;
    const customSettings = relayoutAutoDimensionsForScale(
      { ...fitted.settings, scale: customScale },
      views,
      ctxAuto.layout.scale,
      customScale,
      sections,
    );
    const ctxCustom = issueContext({
      views,
      settings: customSettings,
      sections,
      callout,
      locationOwner,
      meta: { title: 'ShellBox', date: '2026-12-21' },
    });
    assert.deepEqual(drawingIssues(ctxCustom), [], `expected 0 drawing issues at Custom 1:5 scale (${cutView})`);

    // Return to Auto scale
    const backBaseSettings: DrawingSettings = { ...customSettings, scale: undefined };
    const backTargetLayout = layoutSheet(views, backBaseSettings, sectionExtents(backBaseSettings, sections));
    const backSettings = relayoutAutoDimensionsForScale(
      backBaseSettings,
      views,
      ctxCustom.layout.scale,
      backTargetLayout.scale,
      sections,
    );
    const ctxBack = issueContext({
      views,
      settings: backSettings,
      sections,
      callout,
      locationOwner,
      meta: { title: 'ShellBox', date: '2026-12-21' },
    });
    assert.deepEqual(drawingIssues(ctxBack), [], `expected 0 drawing issues after Custom -> Auto round-trip (${cutView})`);
  }
});

test('#1149 drawingIssues flags a dimension bar crossing through another view or slicing across visible lines inside its own view', () => {
  const doc = makeShelledBox40x40x24();
  const b = brepsFor(doc);
  assert.ok('breps' in b);
  const pv = projectViews(b.breps, b.prefixes);
  assert.ok(pv.ok);
  const views = pv.views;
  const settings: DrawingSettings = {
    ...defaultDrawing(),
    sections: [{ id: 'A', view: 'front', at: 20 }],
  };
  const sections = buildSheetSections(doc, settings);
  const callout = (edge: string) => holeCallout(doc.nodes, edge);
  const fitted = autoLayout({
    views,
    settings,
    sections,
    callout,
    meta: { title: 'CrossingCheck', date: '2026-12-21' },
  });

  // Case A (#1149 exact symptom): front view's 40 horizontal dimension bar lands across top view's box
  const baseCtx = issueContext({
    views,
    settings: fitted.settings,
    sections,
    callout,
    meta: { title: 'CrossingCheck', date: '2026-12-21' },
  });
  const frontHoriz = fitted.settings.dimensions.find(
    d => d.kind === 'linear' && d.view === 'front' && d.orient === 'horizontal',
  );
  assert.ok(frontHoriz && frontHoriz.kind === 'linear');
  const frontPlace = baseCtx.layout.views.front;
  const topBox = baseCtx.layout.views.top.box;
  const topMidSheetY = (topBox[1] + topBox[3]) / 2;
  // Sheet Y decreases upward (`sheetY = origin[1] - modelY * scale`), so invert to model Y in front view:
  const modelYInTopView = (frontPlace.origin[1] - topMidSheetY) / frontPlace.scale;

  const crossOtherCtx = issueContext({
    views,
    settings: {
      ...fitted.settings,
      dimensions: fitted.settings.dimensions.map(d =>
        d.id === frontHoriz.id ? { ...d, place: [20, modelYInTopView] } : d,
      ),
    },
    sections,
    callout,
    meta: { title: 'CrossingCheck', date: '2026-12-21' },
  });
  const crossOtherIssues = drawingIssues(crossOtherCtx);
  assert.ok(
    crossOtherIssues.some(iss => iss.dims?.includes(frontHoriz.id) && iss.code === 'TEXT_OVER_LINES'),
    `expected front dimension crossing top view to be flagged (got ${JSON.stringify(crossOtherIssues)})`,
  );

  // Case B: top view's 40 vertical dimension bar placed across top view's interior visible shell walls (x = 10)
  const topVert = fitted.settings.dimensions.find(
    d => d.kind === 'linear' && d.view === 'top' && d.orient === 'vertical',
  );
  assert.ok(topVert && topVert.kind === 'linear');
  const crossOwnCtx = issueContext({
    views,
    settings: {
      ...fitted.settings,
      dimensions: fitted.settings.dimensions.map(d =>
        d.id === topVert.id ? { ...d, place: [10, -20] } : d,
      ),
    },
    sections,
    callout,
    meta: { title: 'CrossingCheck', date: '2026-12-21' },
  });
  const crossOwnIssues = drawingIssues(crossOwnCtx);
  assert.ok(
    crossOwnIssues.some(iss => iss.dims?.includes(topVert.id) && iss.code === 'TEXT_OVER_LINES'),
    `expected top dimension slicing across own view visible shell walls to be flagged (got ${JSON.stringify(crossOwnIssues)})`,
  );
});

test('#4970 FEA, interference, and clearance results bind model/material/simulation/pose fingerprints, turn stale naming changed inputs, and exclude stale verdicts from passes & summaryOf', async () => {
  assert.deepEqual(READS.fea, ['model', 'material', 'simulation']);
  assert.deepEqual(READS.interference, ['model', 'pose']);
  assert.deepEqual(READS.clearance, ['model', 'pose', 'references']);

  const partA = rectanglePart(20, 20, 10);
  const partB = rectanglePart(20, 20, 10);
  const evaluated = await evaluate(partA);
  assert.ok(evaluated.ok);
  const bodyA = evaluated.bodies[0];

  let doc: StudioDoc = withLook(partA, bodyA, { material: 'al6061' });
  doc = {
    ...doc,
    simulation: {
      version: 1,
      material: 'aluminum-6061',
      fixedFaces: [{ bodyKey: bodyA.key, face: 'n1.bottom' }],
      loads: [{ id: 'L1', target: { bodyKey: bodyA.key, face: 'n1.top' }, magnitudeN: 250, direction: '-z' }],
      displayField: 'vonMises',
      meshDivisions: 8,
    },
    instances: [
      { id: 'inst-a', name: 'Plate A', doc: partA, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'inst-b', name: 'Plate B', doc: partB, position: [30, 0, 0], rotation: [0, 0, 0] },
    ],
  };

  const fea = feaResult(doc, 'R1', {
    status: 'ok',
    verdict: 'pass',
    number: 3.4,
    value: { minSafetyFactor: 3.4, maxVonMisesMPa: 81.2 },
  });
  const inter = interferenceResult(doc, 'R1', { status: 'ok', clashes: 0 });
  const clear = clearanceResult(doc, 'R1', { status: 'ok', minClearanceMm: 10, thresholdMm: 2 });

  // Initially current and passing
  for (const r of [fea, inter, clear]) {
    const fSync = inputFreshnessOf(r, doc);
    const fAsync = await freshnessOf(r, doc, evaluate);
    assert.equal(fSync.state, 'current');
    assert.equal(fAsync.state, 'current');
    assert.equal(passes(r, fSync), true);
  }

  // Visual-only displayField toggle on simulation or ghost/opacity on instance does NOT mark stale!
  const visualToggled: StudioDoc = {
    ...doc,
    simulation: { ...doc.simulation!, displayField: 'safetyFactor' },
    instances: doc.instances!.map((inst, idx) => (idx === 1 ? { ...inst, ghost: true, opacity: 0.4 } : inst)),
  };
  assert.equal(inputFreshnessOf(fea, visualToggled).state, 'current');
  assert.equal(inputFreshnessOf(inter, visualToggled).state, 'current');
  assert.equal(inputFreshnessOf(clear, visualToggled).state, 'current');

  // 1. Load / boundary condition change -> FEA turns stale naming 'simulation'; interference/clearance stay current
  const loadChanged: StudioDoc = {
    ...doc,
    simulation: {
      ...doc.simulation!,
      loads: [{ ...doc.simulation!.loads[0], magnitudeN: 500 }],
    },
  };
  const feaAfterLoad = inputFreshnessOf(fea, loadChanged);
  assert.equal(feaAfterLoad.state, 'stale');
  assert.deepEqual(feaAfterLoad.changed, ['simulation']);
  assert.equal(passes(fea, feaAfterLoad), false);
  assert.match(displayOf(fea, feaAfterLoad), /^fea study: STALE — simulation changed since/);
  assert.equal(inputFreshnessOf(inter, loadChanged).state, 'current');

  // 2. Material change -> FEA turns stale naming 'material'
  const matChanged: StudioDoc = {
    ...doc,
    simulation: { ...doc.simulation!, material: 'steel-a36' },
  };
  const feaAfterMat = inputFreshnessOf(fea, matChanged);
  assert.equal(feaAfterMat.state, 'stale');
  assert.deepEqual(feaAfterMat.changed, ['material']);
  assert.equal(passes(fea, feaAfterMat), false);

  // 3. Pose change (mate / named assembly position / poseOverride / occurrence placement) -> interference & clearance turn stale naming 'pose'
  const mateChanged: StudioDoc = {
    ...doc,
    activeAssemblyPositionId: 'pos-closed',
  };
  const interAfterPose = inputFreshnessOf(inter, mateChanged);
  const clearAfterPose = inputFreshnessOf(clear, mateChanged);
  assert.equal(interAfterPose.state, 'stale');
  assert.deepEqual(interAfterPose.changed, ['pose']);
  assert.equal(passes(inter, interAfterPose), false);
  assert.equal(clearAfterPose.state, 'stale');
  assert.deepEqual(clearAfterPose.changed, ['pose']);
  assert.equal(passes(clear, clearAfterPose), false);

  // Live drag / mechanism poseOverride invalidates without mutating doc
  const interWithOverride = inputFreshnessOf(inter, doc, { poseOverride: { 'inst-b': [15, 0, 0] } });
  assert.equal(interWithOverride.state, 'stale');
  assert.deepEqual(interWithOverride.changed, ['pose']);

  // 4. Geometry change -> all three turn stale naming 'model'
  const geomChanged: StudioDoc = {
    ...doc,
    nodes: doc.nodes.map((n, i) => (i === 1 ? ({ ...n, height: 14 } as ModelNode) : n)),
  };
  assert.ok(inputFreshnessOf(fea, geomChanged).changed.includes('model'));
  assert.ok(inputFreshnessOf(inter, geomChanged).changed.includes('model'));
  assert.ok(inputFreshnessOf(clear, geomChanged).changed.includes('model'));

  // 5. Readiness summaryOf never counts stale results as pass
  const summary = summaryOf([
    { result: fea, freshness: feaAfterLoad },
    { result: inter, freshness: interAfterPose },
    { result: clear, freshness: clearAfterPose },
  ]);
  assert.equal(summary.pass, 0);
  assert.equal(summary.stale, 3);
});

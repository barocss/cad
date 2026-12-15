import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectStepSemanticPmi, verifyAp242SemanticPmi } from '@barocss/cad';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, exportStudioStep, partBreps } from '../src/engine/evaluate';
import { cosmeticThreadOverlays, threadLines, threadsOf } from '../src/app/threads';
import { projectViews } from '../src/drawing/project';
import { threadCallouts, threadMarks } from '../src/drawing/threads';
import {
  CLEARANCE_HOLE_PRESETS,
  COUNTERBORE_HOLE_PRESETS,
  COUNTERSINK_HOLE_PRESETS,
  TAPPED_HOLE_PRESETS,
  listHolePresets,
  resolveHolePreset,
} from '../src/standards/holes';
import { THREAD_CATALOG, parseThreadDesignation } from '../src/standards/threads';

function evalOk(doc: StudioDoc) {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.hint} (${res.error.detail ?? ''})`);
  return res;
}

test('#3858 [model-1]: Standard hole preset catalog (clearance/counterbore/countersink/tapped) resolves and builds valid StudioDoc holes', () => {
  assert.ok(CLEARANCE_HOLE_PRESETS.length >= 20);
  assert.ok(COUNTERBORE_HOLE_PRESETS.length >= 18);
  assert.ok(COUNTERSINK_HOLE_PRESETS.length >= 16);
  assert.equal(TAPPED_HOLE_PRESETS.length, THREAD_CATALOG.length);
  assert.equal(listHolePresets('clearance').length, CLEARANCE_HOLE_PRESETS.length);

  // Clearance ISO 273 Close / Normal / Loose
  const m6Close = resolveHolePreset({ kind: 'clearance', size: 'M6', fit: 'close' });
  const m6Normal = resolveHolePreset({ kind: 'clearance', size: 'M6', fit: 'normal' });
  const m6Loose = resolveHolePreset({ kind: 'clearance', size: 'M6', fit: 'loose' });
  assert.ok(m6Close && m6Normal && m6Loose);
  assert.equal(m6Close.diameterMM, 6.4);
  assert.equal(m6Normal.diameterMM, 6.6);
  assert.equal(m6Loose.diameterMM, 7.0);
  assert.ok(m6Normal.callout.includes('6.6') && m6Normal.callout.includes('NORMAL'));

  // Counterbore ISO 4762 M8 + ASME 1/4"
  const m8Cbore = resolveHolePreset({ kind: 'counterbore', size: 'M8' });
  assert.ok(m8Cbore && m8Cbore.counterbore);
  assert.equal(m8Cbore.diameterMM, 9.0);
  assert.equal(m8Cbore.counterbore.diameter, 15.0);
  assert.equal(m8Cbore.counterbore.depth, 8.6);

  const qtrCbore = resolveHolePreset({ kind: 'counterbore', size: '1/4' });
  assert.ok(qtrCbore && qtrCbore.counterbore);
  assert.ok(Math.abs(qtrCbore.counterbore.diameter - 10.312) < 1e-3);

  // Countersink ISO 10642 90° & ASME 82°
  const m6Csk = resolveHolePreset({ kind: 'countersink', size: 'M6' });
  assert.ok(m6Csk);
  assert.equal(m6Csk.countersink, 13.2);
  assert.equal(m6Csk.countersinkAngle, 90);

  const n10Csk = resolveHolePreset({ kind: 'countersink', size: '#10' });
  assert.ok(n10Csk);
  assert.equal(n10Csk.countersinkAngle, 82);

  // Tapped hole presets (ISO Metric, UNC, BSPP, NPT)
  const m8Tap = resolveHolePreset({ kind: 'tapped', size: 'M8x1.25-6H', depthMM: 12 });
  assert.ok(m8Tap);
  assert.equal(m8Tap.diameterMM, 6.8);
  assert.equal(m8Tap.radius, 3.4);
  assert.equal(m8Tap.thread, 'M8x1.25-6H');
  assert.equal(m8Tap.callout, 'M8×1.25-6H ↧ 12');

  const uncTap = resolveHolePreset({ kind: 'tapped', size: '1/4-20 UNC-2B', through: true });
  assert.ok(uncTap);
  assert.equal(uncTap.diameterMM, 5.1);
  assert.equal(uncTap.callout, '1/4-20 UNC-2B THRU');

  const bspTap = resolveHolePreset({ kind: 'tapped', size: 'G1/4', through: true });
  assert.ok(bspTap);
  assert.equal(bspTap.diameterMM, 11.8);

  const nptTap = resolveHolePreset({ kind: 'tapped', size: '1/2-14 NPT', depthMM: 15 });
  assert.ok(nptTap);
  assert.equal(nptTap.diameterMM, 18.0);

  // Apply presets directly to a real StudioDoc plate and verify clean evaluation
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] }); // 0
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 16 }); // 1
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [20, 20],
    radius: m8Cbore.radius,
    counterbore: { diameter: m8Cbore.counterbore.diameter, depth: m8Cbore.counterbore.depth },
  }); // 2
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: 2, side: 'solid' },
    center: [55, 20],
    radius: m8Tap.radius,
    thread: m8Tap.thread,
  }); // 3
  const ev = evalOk(doc);
  assert.equal(ev.bodies.length, 1);
  assert.ok((ev.bodies[0].volume ?? 0) > 0 && (ev.bodies[0].volume ?? 0) < 80 * 40 * 16);
});

test('#3858 [model-2]: StudioDoc face-thread cosmetic <-> modeled toggle preserves downstream TopoKey v2 and surfaces mismatch warnings', () => {
  const buildDoc = (mode: 'cosmetic' | 'modeled', holeRadius = 3.4): StudioDoc => {
    let d: StudioDoc = emptyDoc();
    d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] }); // 0
    d = withNode(d, { kind: 'extrude', sketch: 0, height: 12 }); // 1
    d = withNode(d, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [14, 20], radius: holeRadius }); // 2 -> n2.side0
    d = withNode(d, { kind: 'face-thread', parent: { node: 2, side: 'solid' }, face: 'n2.side0', mode, designation: 'M8x1.25-6H', length: 8 }); // 3
    d = withNode(d, { kind: 'chamfer', parent: { node: 3, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 1.5 }); // 4
    return d;
  };

  const cosEv = evalOk(buildDoc('cosmetic'));
  const modEv = evalOk(buildDoc('modeled'));
  const cosBackEv = evalOk(buildDoc('cosmetic'));

  assert.equal(cosEv.bodies.length, 1);
  assert.equal(modEv.bodies.length, 1);
  assert.equal(cosEv.bodies[0].cosmeticThreads?.length, 1);
  assert.equal(cosEv.bodies[0].cosmeticThreads[0].designation, 'M8x1.25-6H');
  assert.equal(cosEv.bodies[0].cosmeticThreads[0].effectiveDepthMM, 8);
  assert.equal(modEv.bodies[0].cosmeticThreads, undefined);
  assert.ok(modEv.bodies[0].mesh.faces.length > cosEv.bodies[0].mesh.faces.length, 'modeled mode increases B-Rep face count');
  assert.equal(cosBackEv.bodies[0].mesh.faces.length, cosEv.bodies[0].mesh.faces.length);
  assert.ok(Math.abs((cosBackEv.bodies[0].volume ?? 0) - (cosEv.bodies[0].volume ?? 0)) < 1e-6);

  // Diameter mismatch warning (Ø5.0 mm bore given M8x1.25-6H) surfaces in BodyResult.notes & cosmeticThreads
  const warnEv = evalOk(buildDoc('cosmetic', 2.5));
  assert.ok(warnEv.bodies[0].cosmeticThreads?.[0].warnings.some(w => w.code === 'COSMETIC_THREAD_DIAMETER_MISMATCH'));
  assert.ok(warnEv.bodies[0].notes?.some(n => n.warning && n.text.includes('M8x1.25-6H')));
});

test('#3858 [model-3]: 2D drawing ISO 6410 marks & callouts, STEP AP242 PMI, and viewport overlay stay 1:1 consistent', () => {
  const m8 = parseThreadDesignation('M8x1.25-6H');
  assert.equal(m8.ok, true);

  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30] }); // 0
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 14 }); // 1
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [15, 15], radius: 3.4 }); // 2 -> n2.side0
  doc = withNode(doc, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [35, 15], radius: 2.55 }); // 3 -> n3.side0
  doc = withNode(doc, { kind: 'face-thread', parent: { node: 3, side: 'solid' }, face: 'n2.side0', mode: 'cosmetic', designation: 'M8x1.25-6H', length: 8 }); // 4
  doc = withNode(doc, { kind: 'face-thread', parent: { node: 4, side: 'solid' }, face: 'n3.side0', mode: 'cosmetic', designation: '1/4-20 UNC-2B' }); // 5

  const ev = evalOk(doc);
  const body = ev.bodies[0];
  const breps = partBreps(doc);
  assert.equal(breps.length, 1);

  const threads = threadsOf(doc.nodes, {});
  assert.equal(threads.size, 2);

  // 1. Viewport lightweight overlay hook produces pitch-spaced rings for both faces with zero B-Rep inflation
  const overlays = cosmeticThreadOverlays(threads, body.mesh);
  assert.equal(overlays.length, 2);
  const m8Overlay = overlays.find(o => o.designation === 'M8x1.25-6H');
  const uncOverlay = overlays.find(o => o.designation === '1/4-20 UNC-2B');
  assert.ok(m8Overlay && uncOverlay);
  assert.equal(m8Overlay.effectiveDepthMM, 8);
  assert.equal(m8Overlay.fullLength, false);
  assert.equal(m8Overlay.callout, 'M8×1.25-6H ↧ 8');
  assert.ok(m8Overlay.lineSegments.length > 0);
  assert.equal(uncOverlay.effectiveDepthMM, 14);
  assert.equal(uncOverlay.fullLength, true);
  assert.equal(uncOverlay.callout, '1/4-20 UNC-2B THRU');
  assert.ok(threadLines(threads, body.mesh).length > 0);

  // 2. 2D Drawing Projection: Top view (end-on 3/4 circle arcs) + Front view (side hidden lines + partial limit line)
  const projected = projectViews([breps[0].brep]);
  assert.equal(projected.ok, true);
  const vpTop = { id: 'top' as const, scale: 1, origin: [100, 100] as [number, number], box: [0, 0, 200, 200] as [number, number, number, number] };
  const vpFront = { id: 'front' as const, scale: 1, origin: [100, 100] as [number, number], box: [0, 0, 200, 200] as [number, number, number, number] };
  const prTop = projected.views.top;
  const topMarks = threadMarks(vpTop, prTop, threads, true);
  const threeQuarterArcs = topMarks.filter(m => m.kind === 'arc' && Math.abs((m.t1 - m.t0) - 1.5 * Math.PI) < 1e-6);
  assert.equal(threeQuarterArcs.length, 2, 'top view must draw ISO 6410 3/4 circle arcs for both cosmetic threads');

  const prFront = projected.views.front;
  const frontMarks = threadMarks(vpFront, prFront, threads, true);
  const sideLines = frontMarks.filter(m => m.kind === 'line');
  // 2 parallel lines for UNC THRU + 2 parallel lines + 1 partial termination cross-line for M8 (8 mm depth) = 5 lines!
  assert.equal(sideLines.length, 5, `expected 5 side-view cosmetic thread lines (including partial depth limit line), got ${sideLines.length}`);

  const isoCallouts = threadCallouts(vpTop, prTop, threads, 'ISO');
  const m8Callout = isoCallouts.find(c => c.designation === 'M8x1.25-6H');
  const uncCallout = isoCallouts.find(c => c.designation === '1/4-20 UNC-2B');
  assert.ok(m8Callout && uncCallout);
  assert.equal(m8Callout.text, 'M8×1.25-6H ↧ 8');
  assert.equal(m8Callout.effectiveDepthMM, 8);
  assert.equal(uncCallout.text, '1/4-20 UNC-2B THRU');
  assert.equal(uncCallout.effectiveDepthMM, 14);

  // 3. STEP AP242 Export via exportStudioStep matches 2D drawing designation & effective depth 1:1!
  const step = exportStudioStep(doc, { name: 'threaded-plate', timestamp: '2026-12-15T00:00:00' });
  assert.equal(step.exportedThreadPmi?.length, 2);
  const pmiReport = inspectStepSemanticPmi(step.text);
  assert.equal(pmiReport.isAp242, true);
  assert.equal(pmiReport.threads.length, 2);

  const verified = verifyAp242SemanticPmi(step.text, {
    threads: [
      { targetFaceName: 'n2.side0', designation: m8Callout.designation, effectiveDepthMM: m8Callout.effectiveDepthMM, internal: true, hand: 'right' },
      { targetFaceName: 'n3.side0', designation: uncCallout.designation, effectiveDepthMM: uncCallout.effectiveDepthMM, internal: true, hand: 'right' },
    ],
  });
  assert.equal(verified.verified, true, `STEP PMI verification mismatches: ${verified.mismatches.join('; ')}`);
});

test('#3858 [model-4]: Adversarial regressions — ambiguous internal/external cosmetic threads & resolveHolePreset depth validation', () => {
  const vpTop = { id: 'top' as const, scale: 1, origin: [100, 100] as [number, number], box: [0, 0, 200, 200] as [number, number, number, number] };
  const vpFront = { id: 'front' as const, scale: 1, origin: [100, 100] as [number, number], box: [0, 0, 200, 200] as [number, number, number, number] };

  // 1. Internal tapped bore with designation 'M8' (NO '6H' suffix) must classify as internal in 2D drawing & callout
  const boreDoc: StudioDoc = {
    version: 1,
    parameters: {},
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { kind: 'extrude', id: 'n1', sketch: 0, height: 12 },
      { kind: 'hole', id: 'n2', parent: { node: 1, side: 'solid' }, face: 'n1.top', center: [20, 20], radius: 3.4 },
      { kind: 'face-thread', id: 'n3', parent: { node: 2, side: 'solid' }, face: 'n2.side0', mode: 'cosmetic', designation: 'M8' },
    ],
  };
  const boreEv = evalOk(boreDoc);
  assert.equal(boreEv.bodies[0].cosmeticThreads?.[0]?.internal, true);
  const boreBrep = partBreps(boreDoc)[0].brep;
  const boreProj = projectViews([boreBrep]);
  assert.equal(boreProj.ok, true);

  // Without passing cosmeticThreads ground truth: geometric radius inference must STILL classify internal!
  const boreThreadsStatic = threadsOf(boreDoc.nodes, {});
  assert.equal(boreThreadsStatic.get('face:n2.side0')?.internal, undefined);
  const boreTopArcs = threadMarks(vpTop, boreProj.views.top, boreThreadsStatic, true).filter(m => m.kind === 'arc');
  assert.equal(boreTopArcs.length, 1);
  assert.ok(Math.abs(boreTopArcs[0].u[0] - 4.0) < 1e-6, `internal M8 end-view crest radius must be 4.0mm, got ${boreTopArcs[0].u[0]}`);
  const boreSideLines = threadMarks(vpFront, boreProj.views.front, boreThreadsStatic, true).filter(m => m.kind === 'line');
  assert.equal(boreSideLines.length, 2);
  assert.ok(boreSideLines.every(l => l.pen === 'hidden'), 'internal bore side-view cosmetic thread must use hidden pen');
  const boreCallouts = threadCallouts(vpTop, boreProj.views.top, boreThreadsStatic, 'ISO');
  assert.equal(boreCallouts[0]?.internal, true);

  // With cosmeticThreads ground truth: threadsOf resolves internal directly!
  const boreThreadsTruth = threadsOf(boreDoc.nodes, {}, boreEv.bodies[0].cosmeticThreads);
  assert.equal(boreThreadsTruth.get('face:n2.side0')?.internal, true);

  // 2. External shaft with explicit diameter & pitch (NO designation) must classify as external (NOT internal!)
  const shaftDoc: StudioDoc = {
    version: 1,
    parameters: {},
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'circle', center: [0, 0], radius: 5 },
      { kind: 'extrude', id: 'n1', sketch: 0, height: 20 },
      { kind: 'face-thread', id: 'n2', parent: { node: 1, side: 'solid' }, face: 'n1.side0', mode: 'cosmetic', diameter: 10, pitch: 1.5 },
    ],
  };
  const shaftEv = evalOk(shaftDoc);
  assert.equal(shaftEv.bodies[0].cosmeticThreads?.[0]?.internal, false);
  const shaftBrep = partBreps(shaftDoc)[0].brep;
  const shaftProj = projectViews([shaftBrep]);
  assert.equal(shaftProj.ok, true);

  const shaftThreadsStatic = threadsOf(shaftDoc.nodes, {});
  assert.equal(shaftThreadsStatic.get('face:n1.side0')?.internal, undefined);
  const shaftTopArcs = threadMarks(vpTop, shaftProj.views.top, shaftThreadsStatic, true).filter(m => m.kind === 'arc');
  assert.equal(shaftTopArcs.length, 1);
  assert.ok(shaftTopArcs[0].u[0] < 5.0 - 0.5, `external M10 end-view root radius must be < 4.5mm, got ${shaftTopArcs[0].u[0]}`);
  const shaftSideLines = threadMarks(vpFront, shaftProj.views.front, shaftThreadsStatic, true).filter(m => m.kind === 'line');
  assert.equal(shaftSideLines.length, 2);
  assert.ok(shaftSideLines.every(l => l.pen === 'thin'), 'external shaft side-view cosmetic thread must use thin pen');
  const shaftCallouts = threadCallouts(vpTop, shaftProj.views.top, shaftThreadsStatic, 'ISO');
  assert.equal(shaftCallouts[0]?.internal, false);

  const shaftThreadsTruth = threadsOf(shaftDoc.nodes, {}, shaftEv.bodies[0].cosmeticThreads);
  assert.equal(shaftThreadsTruth.get('face:n1.side0')?.internal, false);

  // 3. resolveHolePreset must never emit NaN and must reject non-finite or <= 0 depthMM
  const blindNoDepth = resolveHolePreset({ kind: 'clearance', size: 'M6', through: false });
  assert.ok(blindNoDepth, 'blind clearance without explicit depthMM must still resolve cleanly');
  assert.equal(blindNoDepth.callout.includes('NaN'), false, `callout must not contain NaN: ${blindNoDepth.callout}`);
  assert.equal(blindNoDepth.callout, 'Ø6.6 (M6 NORMAL CLEARANCE)');
  assert.equal(resolveHolePreset({ kind: 'clearance', size: 'M6', depthMM: 0 }), undefined);
  assert.equal(resolveHolePreset({ kind: 'clearance', size: 'M6', depthMM: -5 }), undefined);
  assert.equal(resolveHolePreset({ kind: 'clearance', size: 'M6', depthMM: Number.NaN }), undefined);
  assert.equal(resolveHolePreset({ kind: 'clearance', size: 'M6', depthMM: Number.POSITIVE_INFINITY }), undefined);
  assert.equal(resolveHolePreset({ kind: 'tapped', size: 'M8', depthMM: -3 }), undefined);
});

test('#4008 [model-5]: Negative-axis cylinder partial cosmetic thread places ISO 6410 limit line on exact kernel tStart..tEnd end', () => {
  const vpFront = { id: 'front' as const, scale: 1, origin: [100, 100] as [number, number], box: [0, 0, 200, 200] as [number, number, number, number] };

  // Build plate with M8x1.25-6H partial thread (length 5, end '+'), then rotate 180° around X so axisDirection = [0, 0, -1]!
  const doc: StudioDoc = {
    version: 1,
    parameters: {},
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { kind: 'extrude', id: 'n1', sketch: 0, height: 14 },
      { kind: 'hole', id: 'n2', parent: { node: 1, side: 'solid' }, face: 'n1.top', center: [20, 20], radius: 3.4 },
      { kind: 'face-thread', id: 'n3', parent: { node: 2, side: 'solid' }, face: 'n2.side0', mode: 'cosmetic', designation: 'M8x1.25-6H', length: 5, end: '+' },
      { kind: 'rotate', id: 'n4', parent: { node: 3, side: 'solid' }, axis: 'x', angle: 180 },
    ],
  };
  const ev = evalOk(doc);
  const ct = ev.bodies[0].cosmeticThreads?.[0];
  assert.ok(ct);
  assert.ok(ct.axisDirection[2] < -0.999, `expected negative Z axisDirection, got ${ct.axisDirection}`);

  // After 180° X rotation, the cylinder spans z ∈ [-14, 0] and the original top end (was z=14) is now at z=-14,
  // so the 5mm partial thread occupies z ∈ [-14, -9], with the ISO 6410 termination cross-line at z = -9!
  const brep = partBreps(doc)[0].brep;
  const proj = projectViews([brep]);
  assert.equal(proj.ok, true);
  const threads = threadsOf(doc.nodes, {}, ev.bodies[0].cosmeticThreads);
  const frontLines = threadMarks(vpFront, proj.views.front, threads, true).filter(m => m.kind === 'line');
  assert.equal(frontLines.length, 3, `expected 2 parallel lines + 1 partial limit cross-line, got ${frontLines.length}`);
  const limitLine = frontLines.find(l => Math.abs(l.a[1] - l.b[1]) < 1e-6);
  assert.ok(limitLine, 'must draw horizontal ISO 6410 limit cross-line');
  // Front view has up = [0, 0, 1] and origin = [100, 100], scale = 1 -> sheet y = 100 - z (or 100 + z depending on toSheet Y-flip).
  // Compare against the two parallel lines' Y extents: limitLine must be at the inner end (distance 5 from z=-14, distance 9 from z=0)!
  const parallel = frontLines.filter(l => l !== limitLine);
  const ys = parallel.flatMap(l => [l.a[1], l.b[1]]);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  assert.ok(Math.abs((maxY - minY) - 5) < 1e-4, `parallel thread lines must span 5mm, got ${maxY - minY}`);
  // The z=-14 end is further from 0 than z=-9; check limitLine sits at z = -9 (5mm from z=-14 end, NOT at z = -5)!
  const limitY = limitLine.a[1];
  const expectedZ = -9;
  const zEndMinus14 = -14;
  // Project both 3D z values through the exact same view placement!
  const prFront = proj.views.front;
  const yOfZ = (z: number) => vpFront.origin[1] - (z * prFront.up[2]) * vpFront.scale;
  const yLimitExpected = yOfZ(expectedZ);
  const yOtherEnd = yOfZ(zEndMinus14);
  assert.ok(
    Math.abs(limitY - yLimitExpected) < 1e-4 || Math.abs(limitY - (vpFront.origin[1] + expectedZ * prFront.up[2])) < 1e-4,
    `limit line Y (${limitY}) must sit at z=-9 (expected ${yLimitExpected} vs end ${yOtherEnd}), not inverted to z=-5`,
  );
  // Confirm it is strictly closer to z=-14 end (distance 5) than to z=0 end (distance 9), wait: z=-9 is 5 from -14 and 9 from 0,
  // whereas an inverted bug would put the thread on z ∈ [-5, 0] with limit line at z=-5 (which is 5 from z=0)!
  const distToZero = Math.min(
    Math.abs(limitY - yOfZ(0)),
    Math.abs(limitY - (vpFront.origin[1] + 0)),
  );
  assert.ok(Math.abs(distToZero - 9) < 1e-4, `limit line must be 9mm from z=0 (at z=-9), not 5mm (inverted z=-5); got dist=${distToZero}`);

  // Also verify 3D viewport overlays & threadLines land on the exact physical end for BOTH unrotated (+Z) and rotated (-Z) bores!
  const rotOverlays = cosmeticThreadOverlays(threads, ev.bodies[0].mesh);
  assert.equal(rotOverlays.length, 1);
  assert.ok(rotOverlays[0].axisDirection[2] < -0.999, `rotated overlay axisDirection must be [0,0,-1], got ${rotOverlays[0].axisDirection}`);
  const rotZs: number[] = [];
  for (let i = 2; i < rotOverlays[0].lineSegments.length; i += 3) rotZs.push(rotOverlays[0].lineSegments[i]);
  assert.ok(rotZs.length > 0 && Math.min(...rotZs) >= -14 - 1e-4 && Math.max(...rotZs) <= -9 + 1e-4, `rotated rings must lie in z ∈ [-14, -9], got [${Math.min(...rotZs)}, ${Math.max(...rotZs)}]`);

  const unrotDoc: StudioDoc = {
    version: 1,
    parameters: {},
    nodes: doc.nodes.slice(0, 4),
  };
  const unrotEv = evalOk(unrotDoc);
  const unrotThreads = threadsOf(unrotDoc.nodes, {}, unrotEv.bodies[0].cosmeticThreads);
  const unrotOverlays = cosmeticThreadOverlays(unrotThreads, unrotEv.bodies[0].mesh);
  assert.equal(unrotOverlays.length, 1);
  assert.ok(unrotOverlays[0].axisDirection[2] > 0.999, `unrotated overlay axisDirection must be [0,0,1], got ${unrotOverlays[0].axisDirection}`);
  const unrotZs: number[] = [];
  for (let i = 2; i < unrotOverlays[0].lineSegments.length; i += 3) unrotZs.push(unrotOverlays[0].lineSegments[i]);
  assert.ok(unrotZs.length > 0 && Math.min(...unrotZs) >= 9 - 1e-4 && Math.max(...unrotZs) <= 14 + 1e-4, `unrotated + end rings must lie in z ∈ [9, 14], got [${Math.min(...unrotZs)}, ${Math.max(...unrotZs)}]`);
});

import assert from "node:assert/strict";
import test from "node:test";
import { checkOutput, evaluateCadPart, massPropertiesOf } from "@barocss/cad";
import type { Ctx, Selection } from "../src/app/commands";
import { editFields } from "../src/app/editFields";
import { extrudeCommand, revolveCommand } from "../src/app/profileCommands";
import { unusedSketches } from "../src/app/profiles";
import { deleteFeature } from "../src/chat/features";
import { emptyDoc, withNode } from "../src/doc";
import type { LoopSegment, SketchNode, StudioDoc } from "../src/doc/types";
import { evaluateDoc } from "../src/engine/evaluate";
import { toPartDocument } from "../src/engine/part";

const rectLoop = (x0: number, y0: number, x1: number, y1: number): LoopSegment[] => [
  { kind: "line", start: [x0, y0] },
  { kind: "line", start: [x1, y0] },
  { kind: "line", start: [x1, y1] },
  { kind: "line", start: [x0, y1] },
];

const twoArcCircleLoop = (cx: number, cy: number, r: number): LoopSegment[] => [
  { kind: "arc", start: [cx + r, cy], center: [cx, cy], direction: "ccw" },
  { kind: "arc", start: [cx - r, cy], center: [cx, cy], direction: "ccw" },
];

function makeCtx(doc: StudioDoc, selection: Selection): Ctx {
  const ev = evaluateDoc(doc, 0);
  assert.equal(ev.ok, true, ev.ok ? "" : `evaluateDoc failed: ${ev.error.title}`);
  return { doc, bodies: ev.ok ? ev.bodies : [], selection };
}

function assertValidPartOutputs(doc: StudioDoc) {
  const snap = evaluateCadPart(toPartDocument(doc));
  assert.ok(snap.outputs.length >= 1, "expected at least 1 output");
  for (const out of snap.outputs) {
    const chk = checkOutput(out);
    assert.equal(chk.valid, true, `invalid B-Rep on ${out.id}: ${JSON.stringify(chk)}`);
  }
  return snap.outputs;
}

test("#1191: simultaneous multi-region Extrude (touching + curved 2-arc circle + inner hole, One-side / Symmetric / Two-sided / Draft)", () => {
  // Master sketch with 4 regions:
  // Region 0: [0..20, 0..20] (400) minus inner hole [6..10, 6..10] (16) => net area 384
  // Region 1: [20..35, 0..20] touching Region 0 along x = 20 => area 300
  // Region 2: 2-vertex closed circular arc loop at (55, 10), r = 6 => area 36*pi
  // Region 3: disjoint rectangle [75..90, 0..10] => area 150 (left unselected!)
  const master: SketchNode = {
    kind: "sketch",
    profile: "loop",
    segments: rectLoop(0, 0, 20, 20),
    regions: [
      rectLoop(20, 0, 35, 20),
      twoArcCircleLoop(55, 10, 6),
      rectLoop(75, 0, 90, 10),
    ],
    holes: [rectLoop(6, 6, 10, 10)],
  };
  const doc = withNode(emptyDoc(), master);
  const sel012: Selection = {
    bodies: [],
    faces: [],
    edges: [],
    sketches: [0],
    profileRegions: { sketch: 0, indices: [2, 0, 1] },
  };
  const ctx = makeCtx(doc, sel012);

  assert.equal(extrudeCommand.available(ctx).ok, true);
  const defs = extrudeCommand.defaults!(ctx);
  assert.equal(defs.region, "0,1,2");
  const stepText = extrudeCommand.steps!(ctx, defs)[0].text;
  assert.match(stepText, /Regions 1, 2, 3/);

  const regionField = extrudeCommand.fields!(ctx, defs).find(f => f.key === "region");
  assert.ok(regionField && regionField.kind === "choice");
  assert.ok(regionField.options.some(o => o.value === "0,1,2"));

  const handlesOne = extrudeCommand.handles!(ctx, { ...defs, h: 10 });
  assert.equal(handlesOne.length, 1);

  const expectedArea012 = 384 + 300 + 36 * Math.PI;

  // 1. One-side Extrude (h = 10)
  const builtOne = extrudeCommand.build!(ctx, { ...defs, h: 10 });
  assert.equal(builtOne.nodes.length, 2, "must emit clean single Extrude node without leaked sketch copies");
  assert.deepEqual(builtOne.nodes[1].kind === "extrude" ? builtOne.nodes[1].regions : undefined, [0, 1, 2]);
  assert.deepEqual(unusedSketches(builtOne.nodes, true), [0], "master sketch must stay available for remaining regions");
  const outsOne = assertValidPartOutputs(builtOne);
  const volOne = outsOne.reduce((s, o) => s + massPropertiesOf(o).volume, 0);
  assert.ok(Math.abs(volOne - expectedArea012 * 10) / (expectedArea012 * 10) < 1e-3);

  // 2. Symmetric Extrude (h = 12 => z in [-6, +6])
  const builtSym = extrudeCommand.build!(ctx, { ...defs, direction: "symmetric", h: 12 });
  const outsSym = assertValidPartOutputs(builtSym);
  const volSym = outsSym.reduce((s, o) => s + massPropertiesOf(o).volume, 0);
  assert.ok(Math.abs(volSym - expectedArea012 * 12) / (expectedArea012 * 12) < 1e-3);
  const evSym = evaluateDoc(builtSym, 0);
  assert.equal(evSym.ok, true);
  if (evSym.ok) {
    const minZ = Math.min(...evSym.bodies.map(b => b.mesh.bounds.min[2]));
    const maxZ = Math.max(...evSym.bodies.map(b => b.mesh.bounds.max[2]));
    assert.ok(Math.abs(minZ - (-6)) < 1e-4 && Math.abs(maxZ - 6) < 1e-4);
  }

  // 3. Two-sided Extrude (h = 8, h2 = 4 => z in [-4, +8])
  const handlesTwo = extrudeCommand.handles!(ctx, { ...defs, direction: "two-sided", h: 8, h2: 4 });
  assert.equal(handlesTwo.length, 2);
  const builtTwo = extrudeCommand.build!(ctx, { ...defs, direction: "two-sided", h: 8, h2: 4 });
  const outsTwo = assertValidPartOutputs(builtTwo);
  const volTwo = outsTwo.reduce((s, o) => s + massPropertiesOf(o).volume, 0);
  assert.ok(Math.abs(volTwo - expectedArea012 * 12) / (expectedArea012 * 12) < 1e-3);

  // 4. Drafted multi-region Extrude (Regions 0 + 3 with +3 deg flare and -3 deg taper)
  const builtDraftOut = extrudeCommand.build!(ctx, { ...defs, region: "0,3", h: 6, draft: 3 });
  const outsDraftOut = assertValidPartOutputs(builtDraftOut);
  const volDraftOut = outsDraftOut.reduce((s, o) => s + massPropertiesOf(o).volume, 0);
  const builtDraftIn = extrudeCommand.build!(ctx, { ...defs, region: "0,3", h: 6, draft: -3 });
  const outsDraftIn = assertValidPartOutputs(builtDraftIn);
  const volDraftIn = outsDraftIn.reduce((s, o) => s + massPropertiesOf(o).volume, 0);
  assert.ok(volDraftOut > 0 && volDraftIn > 0 && Math.abs(volDraftOut - volDraftIn) > 1);
});

test("#1191: reusable master sketch across multi-region Join + Through-all Cut + parametric update + History edit + deleteFeature", () => {
  // Base plate 100 x 40 x H_BASE (10 mm => 40,000 mm^3)
  let doc: StudioDoc = { ...emptyDoc(), parameters: { H_BASE: 10 } };
  doc = withNode(doc, { kind: "sketch", profile: "rectangle", min: [0, 0], max: [100, 40] });
  doc = withNode(doc, { kind: "extrude", sketch: 0, height: { parameter: "H_BASE" } });

  // Face-hosted master sketch on top face z = 10 with 4 regions:
  // Bosses: Region 0 [8..18, 10..30] (200), Region 1 [24..34, 10..30] (200)
  // Pockets: Region 2 [50..60, 10..30] (200), Region 3 [70..80, 10..30] (200)
  const topPlane = { origin: [0, 0, 10] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  const faceMaster: SketchNode = {
    kind: "sketch",
    profile: "loop",
    on: { node: 1, side: "solid" },
    plane: topPlane,
    segments: rectLoop(8, 10, 18, 30),
    regions: [
      rectLoop(24, 10, 34, 30),
      rectLoop(50, 10, 60, 30),
      rectLoop(70, 10, 80, 30),
    ],
  };
  doc = withNode(doc, faceMaster); // sketch index = 2

  // Step 1: Join Regions 0 & 1 upward by 6 mm (+2400 mm^3)
  const joinCtx = makeCtx(doc, {
    bodies: [],
    faces: [],
    edges: [],
    sketches: [2],
    profileRegions: { sketch: 2, indices: [0, 1] },
  });
  const joinDefs = extrudeCommand.defaults!(joinCtx);
  assert.equal(joinDefs.region, "0,1");
  doc = extrudeCommand.build!(joinCtx, { ...joinDefs, op: "join", h: 6 });
  assert.ok(unusedSketches(doc.nodes, true).includes(2), "master sketch 2 must stay reusable after multi-region Join");
  const afterJoinOuts = assertValidPartOutputs(doc);
  assert.equal(afterJoinOuts.length, 1);
  assert.ok(Math.abs(massPropertiesOf(afterJoinOuts[0]).volume - (40000 + 400 * 6)) < 1e-3);

  // Step 2: Through-all Cut Regions 2 & 3 from the SAME master sketch (-400 * 10 = -4000 mm^3)
  const cutCtx = makeCtx(doc, {
    bodies: [],
    faces: [],
    edges: [],
    sketches: [2],
    profileRegions: { sketch: 2, indices: [2, 3] },
  });
  const cutDefs = extrudeCommand.defaults!(cutCtx);
  assert.equal(cutDefs.region, "2,3");
  doc = extrudeCommand.build!(cutCtx, { ...cutDefs, op: "cut", depth: "through" });
  const afterCutOuts = assertValidPartOutputs(doc);
  assert.equal(afterCutOuts.length, 1);
  assert.ok(Math.abs(massPropertiesOf(afterCutOuts[0]).volume - (40000 + 2400 - 4000)) < 1e-3);

  // Step 3: History edit on boss Extrude (node index 3) — switch Region from "0,1" to "0"
  const bossFields = editFields(doc.nodes, 3, doc.parameters);
  const regEdit = bossFields.find(f => f.key === "region");
  assert.ok(regEdit && regEdit.kind === "choice");
  assert.equal(regEdit.get(doc.nodes), "0,1");
  const updatedNodes = regEdit.set(doc.nodes, "0");
  const singleBossDoc: StudioDoc = { ...doc, nodes: updatedNodes };
  const singleBossOuts = assertValidPartOutputs(singleBossDoc);
  assert.ok(Math.abs(massPropertiesOf(singleBossOuts[0]).volume - (40000 + 200 * 6 - 4000)) < 1e-3);

  // Step 4: Deleting the only subset extrusion on an isolated master sketch preserves the master sketch
  const isolated = extrudeCommand.build!(
    makeCtx(withNode(emptyDoc(), {
      kind: "sketch",
      profile: "loop",
      segments: rectLoop(0, 0, 10, 10),
      regions: [rectLoop(20, 0, 30, 10), rectLoop(40, 0, 50, 10)],
    }), { bodies: [], faces: [], edges: [], sketches: [0], profileRegions: { sketch: 0, indices: [0, 2] } }),
    { h: 5 },
  );
  const delRes = deleteFeature(isolated, 1);
  assert.ok("doc" in delRes);
  assert.equal(delRes.doc.nodes.length, 1);
  assert.equal(delRes.doc.nodes[0].kind, "sketch");
});

test("#1191: simultaneous multi-region Revolve (touching stepped-shaft merge, disjoint rings, Cut & Join on shaft, Symmetric & Two-sided)", () => {
  // Master sketch in XY revolved around Y axis (x > 0):
  // Region 0: [6..14, 0..10] -> ring inner r=6, outer r=14, h=10 => vol = pi*(196 - 36)*10 = 1600*pi
  // Region 1: [6..10, 10..20] touching Region 0 along y = 10 -> ring inner r=6, outer r=10, h=10 => vol = pi*(100 - 36)*10 = 640*pi
  // Region 2: [6..12, 30..38] disjoint collar -> ring inner r=6, outer r=12, h=8 => vol = pi*(144 - 36)*8 = 864*pi
  // Region 3: [20..24, 30..38] unused outer ring
  const revMaster: SketchNode = {
    kind: "sketch",
    profile: "loop",
    segments: rectLoop(6, 0, 14, 10),
    regions: [
      rectLoop(6, 10, 10, 20),
      rectLoop(6, 30, 12, 38),
      rectLoop(20, 30, 24, 38),
    ],
  };
  const doc = withNode(emptyDoc(), revMaster);

  // 1. Touching regions [0, 1] -> merged into 1 unified watertight stepped-cylinder ring!
  const ctxTouch = makeCtx(doc, {
    bodies: [],
    faces: [],
    edges: [],
    sketches: [0],
    profileRegions: { sketch: 0, indices: [0, 1] },
  });
  assert.equal(revolveCommand.available(ctxTouch).ok, true);
  const defsTouch = revolveCommand.defaults!(ctxTouch);
  assert.equal(defsTouch.region, "0,1");
  const builtTouch = revolveCommand.build!(ctxTouch, defsTouch);
  const evTouch = evaluateDoc(builtTouch, 0);
  assert.equal(evTouch.ok, true);
  if (evTouch.ok) {
    assert.equal(evTouch.bodies.length, 1, "touching revolved regions must unite into 1 body");
    const expectedVol = (1600 + 640) * Math.PI;
    assert.ok(Math.abs((evTouch.bodies[0].volume ?? 0) - expectedVol) / expectedVol < 1e-3);
  }
  assertValidPartOutputs(builtTouch);

  // 2. Disjoint regions [0, 2] -> 2 separate watertight revolved rings
  const ctxDisjoint = makeCtx(doc, {
    bodies: [],
    faces: [],
    edges: [],
    sketches: [0],
    profileRegions: { sketch: 0, indices: [0, 2] },
  });
  const defsDisjoint = revolveCommand.defaults!(ctxDisjoint);
  assert.equal(defsDisjoint.region, "0,2");
  const builtDisjoint = revolveCommand.build!(ctxDisjoint, defsDisjoint);
  const evDisjoint = evaluateDoc(builtDisjoint, 0);
  assert.equal(evDisjoint.ok, true);
  if (evDisjoint.ok) {
    assert.equal(evDisjoint.bodies.length, 2, "disjoint revolved regions must produce 2 separate bodies");
    const totalVol = evDisjoint.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const expectedVol = (1600 + 864) * Math.PI;
    assert.ok(Math.abs(totalVol - expectedVol) / expectedVol < 1e-3);
  }

  // 3. Partial Symmetric (180 deg) & Two-sided (120 + 60 = 180 deg) on [0, 1]
  const builtSym = revolveCommand.build!(ctxTouch, { ...defsTouch, direction: "symmetric", deg: 180 });
  const outsSym = assertValidPartOutputs(builtSym);
  const halfVol = 0.5 * (1600 + 640) * Math.PI;
  assert.ok(Math.abs(massPropertiesOf(outsSym[0]).volume - halfVol) / halfVol < 1e-3);

  const handlesTwo = revolveCommand.handles!(ctxTouch, { ...defsTouch, direction: "two-sided", deg: 120, deg2: 60 });
  assert.ok(handlesTwo.some(h => h.key === "deg") && handlesTwo.some(h => h.key === "deg2"));

  // 4. Multi-region Revolve Cut: cut 2 simultaneous annular grooves into a solid shaft (r = 15, y in [0..45])
  let shaftDoc = withNode(emptyDoc(), {
    kind: "sketch",
    profile: "rectangle",
    min: [0, 0],
    max: [15, 45],
  });
  shaftDoc = withNode(shaftDoc, { kind: "revolve", sketch: 0, axis: "y", angle: 360 });
  // Groove master sketch with 2 grooves at y in [8..12] and y in [28..32] (x in [11..16]) + unused region
  shaftDoc = withNode(shaftDoc, {
    kind: "sketch",
    profile: "loop",
    segments: rectLoop(11, 8, 16, 12),
    regions: [
      rectLoop(11, 28, 16, 32),
      rectLoop(20, 10, 25, 15),
    ],
  });
  const grooveCtx = makeCtx(shaftDoc, {
    bodies: [],
    faces: [],
    edges: [],
    sketches: [2],
    profileRegions: { sketch: 2, indices: [0, 1] },
  });
  const grooveDefs = revolveCommand.defaults!(grooveCtx);
  assert.equal(grooveDefs.region, "0,1");
  const groovedDoc = revolveCommand.build!(grooveCtx, { ...grooveDefs, op: "cut" });
  const groovedOuts = assertValidPartOutputs(groovedDoc);
  assert.equal(groovedOuts.length, 1);
  // Shaft vol = pi * 15^2 * 45 = 10125*pi; each groove removes x in [11..15], h = 4 => pi*(225 - 121)*4 = 416*pi (x2 = 832*pi)
  const expectedGroovedVol = (10125 - 832) * Math.PI;
  assert.ok(Math.abs(massPropertiesOf(groovedOuts[0]).volume - expectedGroovedVol) / expectedGroovedVol < 1e-3);
});

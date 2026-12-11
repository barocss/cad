#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Phase 2 Engine Exhaustive Audit — Multi-Step Chains, Parametric TNP Regen & Unaudited Operations (#179).
 *
 * Exercises the EXACT cad-studio command pipeline:
 *   commandById -> available -> defaults -> build -> evaluateDoc -> checkBrep(strict)
 * plus:
 *   - Upstream parameter mutation (+20% / -15%) TNP survival checks
 *   - .bcad binary container (encodeStudioFile -> readStudioFile -> evaluateDoc) exact roundtrip
 *   - Unaudited operations matrix (mirror, linear-pattern, circular-pattern, split, scale uniform/non-uniform,
 *     move, rotate, align, replace-face, thicken on open surfaces, revolve 180/360, sweep 3D/closed, loft 2-4sec+rail)
 *   - Child-process per-case isolation with hang timeout so a single kernel hang never aborts the audit.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let checkBrep, brepVolume, commandById, evaluateDoc, partSnapshot;
let emptyDoc, encodeStudioFile, readStudioFile, withNode;
let outlineSegments, slotSegments, ellipseOutline, splineOutline;

async function loadRuntime(bundlePath) {
  const rt = await import(pathToFileURL(bundlePath).href);
  ({
    checkBrep,
    brepVolume,
    commandById,
    evaluateDoc,
    partSnapshot,
    emptyDoc,
    encodeStudioFile,
    readStudioFile,
    withNode,
    outlineSegments,
    slotSegments,
    ellipseOutline,
    splineOutline,
  } = rt);
}

const EMPTY_SEL = { faces: [], edges: [], bodies: [] };
const XY_PLANE = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
const XZ_PLANE = { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };

// ── Command & Selection Helpers ──────────────────────────────────────────────

function formatEvalErr(err) {
  if (!err) return 'unknown';
  const parts = [err.code, err.node !== undefined ? `node#${err.node}` : '', err.detail || err.message || ''].filter(Boolean);
  return parts.join(' ');
}

function evalOrThrow(doc, label) {
  const ev = evaluateDoc(doc, 0);
  if (!ev.ok) throw new Error(`${label}: evaluateDoc failed: ${formatEvalErr(ev.error)}`);
  return ev;
}

function runCmd(doc, id, sel, overrides = {}, extraCtx = {}) {
  const ev = evalOrThrow(doc, `before ${id}`);
  const cmd = commandById(id);
  if (!cmd) throw new Error(`Unknown command: ${id}`);
  const ctx = { doc, bodies: ev.bodies, selection: sel, ...extraCtx };
  const avail = cmd.available(ctx);
  if (!avail.ok) throw new Error(`Command ${id} unavailable: ${avail.reason}`);
  const vals = { ...(cmd.defaults ? cmd.defaults(ctx) : {}), ...overrides };
  return cmd.build(ctx, vals);
}

function lastBodyRef(doc) {
  return { node: doc.nodes.length - 1, side: 'solid' };
}

function bodyIndexOf(bodies, ref) {
  const idx = bodies.findIndex(b => b.ref.node === ref.node && b.ref.side === ref.side);
  return idx >= 0 ? idx : bodies.length - 1;
}

function findTopPlanarFace(body) {
  let best = -1;
  let bestZ = -Infinity;
  for (let i = 0; i < body.mesh.faces.length; i++) {
    const f = body.mesh.faces[i];
    if (f.kind === 'plane' && f.normal && f.normal[2] > 0.9 && f.centroid && f.centroid[2] > bestZ) {
      bestZ = f.centroid[2];
      best = i;
    }
  }
  return best;
}

function findBottomPlanarFace(body) {
  let best = -1;
  let bestZ = Infinity;
  for (let i = 0; i < body.mesh.faces.length; i++) {
    const f = body.mesh.faces[i];
    if (f.kind === 'plane' && f.normal && f.normal[2] < -0.9 && f.centroid && f.centroid[2] < bestZ) {
      bestZ = f.centroid[2];
      best = i;
    }
  }
  return best;
}

function findSidePlanarFace(body) {
  for (let i = 0; i < body.mesh.faces.length; i++) {
    const f = body.mesh.faces[i];
    if (f.kind === 'plane' && f.normal && Math.abs(f.normal[2]) < 0.15) return i;
  }
  return -1;
}

function findTopEdge(body, preferStraight = false) {
  let best = -1;
  let bestZ = -Infinity;
  for (let i = 0; i < body.mesh.edges.length; i++) {
    const e = body.mesh.edges[i];
    if (preferStraight && !e.straight) continue;
    const pts = e.points && e.points.length ? e.points : (e.a && e.b ? [e.a, e.b] : []);
    if (!pts.length) continue;
    const avgZ = pts.reduce((s, p) => s + p[2], 0) / pts.length;
    if (avgZ > bestZ) {
      bestZ = avgZ;
      best = i;
    }
  }
  return best;
}

function findBottomEdge(body, preferStraight = false) {
  let best = -1;
  let bestZ = Infinity;
  for (let i = 0; i < body.mesh.edges.length; i++) {
    const e = body.mesh.edges[i];
    if (preferStraight && !e.straight) continue;
    const pts = e.points && e.points.length ? e.points : (e.a && e.b ? [e.a, e.b] : []);
    if (!pts.length) continue;
    const avgZ = pts.reduce((s, p) => s + p[2], 0) / pts.length;
    if (avgZ < bestZ) {
      bestZ = avgZ;
      best = i;
    }
  }
  return best;
}

function findSheetStraightEdges(body) {
  const out = [];
  for (let i = 0; i < body.mesh.edges.length; i++) {
    const e = body.mesh.edges[i];
    if (!e.straight || !e.a || !e.b) continue;
    const len = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]);
    if (len > 5 && Math.abs(e.a[2] - e.b[2]) < 1e-3) out.push(i);
  }
  return out;
}

function checkAllStrictBreps(doc, ev) {
  const snap = partSnapshot(doc);
  const outputs = snap?.outputs ?? [];
  const invalid = [];
  let totalVol = 0;
  for (let i = 0; i < outputs.length; i++) {
    const out = outputs[i];
    const brep = out?.brep;
    if (!brep) continue;
    const chk = checkBrep(brep, { strict: true });
    if (!chk.valid) {
      invalid.push({
        body: `out#${i}`,
        issues: (chk.issues ?? []).slice(0, 3).map(x => (typeof x === 'string' ? x : `${x.code ?? ''}:${x.message ?? x}`)).join(' | ') || 'invalid',
      });
    }
    try {
      const v = brepVolume(brep);
      if (Number.isFinite(v)) totalVol += Math.abs(v);
    } catch {
      // open sheet bodies have no closed volume
    }
  }
  return { count: ev.bodies.length, brepCount: outputs.length, invalid, totalVol };
}

function mutateUpstream(doc, factor, mutator) {
  const clone = structuredClone(doc);
  mutator(clone, factor);
  return clone;
}

// ── Section 1: 12 Realistic Multi-Step Chains + TNP Regen + .bcad Roundtrip ──

function buildChains() {
  const chains = [];
  const add = (id, desc, buildFn, mutateFn, expectedBodies = 1) =>
    chains.push({ id, desc, buildFn, mutateFn, expectedBodies });

  // Chain 1: Curved Slot Sketch -> Extrude -> Pocket Cut -> Fillet -> Shell(top) -> Hole(bottom)
  add(
    'chain01:slot-extrude-cut-fillet-shell-hole',
    'Curved Slot -> Extrude -> Cut -> Fillet -> Shell -> Hole',
    () => {
      const segs = slotSegments([0, 0], [36, 0], 14);
      let d = withNode(emptyDoc(), {
        kind: 'sketch',
        profile: 'loop',
        segments: segs,
        slot: { a: [0, 0], b: [36, 0], r: 14 },
        plane: XY_PLANE,
      });
      d = withNode(d, { kind: 'extrude', sketch: 0, height: 22 });
      const baseRef = lastBodyRef(d);
      d = runCmd(d, 'box', EMPTY_SEL, { w: 12, d: 8, h: 10, x: 12, y: -4, z: 14 });
      const cutRef = lastBodyRef(d);
      d = withNode(d, { kind: 'difference', parent: baseRef, tool: cutRef });
      let ev = evalOrThrow(d, 'chain01.diff');
      const bi = bodyIndexOf(ev.bodies, lastBodyRef(d));
      const botEdge = findBottomEdge(ev.bodies[bi], true);
      d = runCmd(d, 'fillet', { faces: [], edges: [{ body: bi, edge: botEdge }], bodies: [] }, { r: 2 });
      ev = evalOrThrow(d, 'chain01.fillet');
      const bi2 = bodyIndexOf(ev.bodies, lastBodyRef(d));
      const topFace = findTopPlanarFace(ev.bodies[bi2]);
      d = runCmd(d, 'shell', { faces: [{ body: bi2, face: topFace }], edges: [], bodies: [] }, { t: 2 });
      ev = evalOrThrow(d, 'chain01.shell');
      const bi3 = bodyIndexOf(ev.bodies, lastBodyRef(d));
      const botFace = findBottomPlanarFace(ev.bodies[bi3]);
      d = runCmd(d, 'hole', { faces: [{ body: bi3, face: botFace }], edges: [], bodies: [] }, { d: 6, depth: 5, through: false });
      return d;
    },
    (doc, f) => {
      const sk = doc.nodes[0];
      sk.segments = slotSegments([0, 0], [36 * f, 0], 14 * f);
      sk.slot = { a: [0, 0], b: [36 * f, 0], r: 14 * f };
      doc.nodes[1].height = 22 * f;
    },
    1,
  );

  // Chain 2: Box -> Draft(side 5°) -> Fillet(top) -> Mirror(join) -> Linear Pattern(3x)
  add(
    'chain02:box-draft-fillet-mirror-linpat',
    'Box -> Draft -> Fillet -> Mirror -> Linear Pattern (3x)',
    () => {
      let d = runCmd(emptyDoc(), 'box', EMPTY_SEL, { w: 30, d: 24, h: 18, x: 0, y: 0, z: 0 });
      let ev = evalOrThrow(d, 'chain02.box');
      const sideFace = findSidePlanarFace(ev.bodies[0]);
      d = runCmd(d, 'draft', { faces: [{ body: 0, face: sideFace }], edges: [], bodies: [] }, { angle: 5 });
      ev = evalOrThrow(d, 'chain02.draft');
      const topEdge = findTopEdge(ev.bodies[0], true);
      d = runCmd(d, 'fillet', { faces: [], edges: [{ body: 0, edge: topEdge }], bodies: [] }, { r: 2 });
      ev = evalOrThrow(d, 'chain02.fillet');
      d = runCmd(d, 'mirror', { faces: [], edges: [], bodies: [0] }, { plane: 'yz', at: 0, result: 'combined' });
      ev = evalOrThrow(d, 'chain02.mirror');
      const bi = ev.bodies.length - 1;
      d = runCmd(d, 'linear-pattern', { faces: [], edges: [], bodies: [bi] }, { axis: 'y', count: 3, spacing: 36, result: 'separate' });
      return d;
    },
    (doc, f) => {
      // Box command emits sketch + extrude
      if (doc.nodes[0]?.kind === 'sketch' && doc.nodes[0].profile === 'rectangle') {
        doc.nodes[0].max = [30 * f, 24 * f];
        doc.nodes[1].height = 18 * f;
      } else if (doc.nodes[0]?.kind === 'box') {
        doc.nodes[0].max = [30 * f, 24 * f, 18 * f];
      }
    },
    3,
  );

  // Chain 3: Revolve(360°) -> Hole(top) -> Chamfer(rim) -> Circular Pattern(3x)
  add(
    'chain03:revolve-hole-chamfer-circpat',
    'Revolve -> Hole -> Chamfer -> Circular Pattern (3x)',
    () => {
      let d = withNode(emptyDoc(), {
        kind: 'sketch',
        profile: 'polygon',
        points: [[10, 0], [26, 0], [26, 10], [18, 10], [18, 22], [10, 22]],
        plane: XZ_PLANE,
      });
      d = withNode(d, { kind: 'revolve', sketch: 0, axis: 'y', angle: 360 });
      let ev = evalOrThrow(d, 'chain03.revolve');
      const topFace = findTopPlanarFace(ev.bodies[0]);
      d = runCmd(d, 'hole', { faces: [{ body: 0, face: topFace }], edges: [], bodies: [] }, { d: 4, x: 14, y: 0, through: true });
      ev = evalOrThrow(d, 'chain03.hole');
      const topEdge = findTopEdge(ev.bodies[0], false);
      d = runCmd(d, 'chamfer', { faces: [], edges: [{ body: 0, edge: topEdge }], bodies: [] }, { d: 1.2 });
      ev = evalOrThrow(d, 'chain03.chamfer');
      d = runCmd(d, 'move', { faces: [], edges: [], bodies: [0] }, { x: 45, y: 0, z: 0 });
      ev = evalOrThrow(d, 'chain03.move');
      d = runCmd(d, 'circular-pattern', { faces: [], edges: [], bodies: [0] }, { axis: 'z', count: 3, angle: 360, result: 'separate' });
      return d;
    },
    (doc, f) => {
      doc.nodes[0].points = [
        [10 * f, 0],
        [26 * f, 0],
        [26 * f, 10 * f],
        [18 * f, 10 * f],
        [18 * f, 22 * f],
        [10 * f, 22 * f],
      ];
    },
    3,
  );

  // Chain 4: Curved Sweep -> Split Body -> Mirror -> Union
  add(
    'chain04:sweep-split-mirror-union',
    'Curved Sweep -> Split -> Mirror -> Union',
    () => {
      let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6, plane: XY_PLANE });
      d = withNode(d, {
        kind: 'sweep',
        sketch: 0,
        path: [
          { kind: 'straight', length: 18 },
          { kind: 'bend', radius: 14, angle: 90, toward: 'x' },
          { kind: 'straight', length: 18 },
        ],
      });
      let ev = evalOrThrow(d, 'chain04.sweep');
      d = runCmd(d, 'split', { faces: [], edges: [], bodies: [0] }, { axis: 'z', at: 10, keep: 'both' });
      ev = evalOrThrow(d, 'chain04.split');
      const topIdx = ev.bodies.length - 1;
      d = runCmd(d, 'mirror', { faces: [], edges: [], bodies: [topIdx] }, { plane: 'xy', at: 10, result: 'separate' });
      ev = evalOrThrow(d, 'chain04.mirror');
      if (ev.bodies.length >= 2) {
        const a = ev.bodies[ev.bodies.length - 2].ref;
        const b = ev.bodies[ev.bodies.length - 1].ref;
        d = withNode(d, { kind: 'union', left: a, right: b });
      }
      return d;
    },
    (doc, f) => {
      doc.nodes[0].radius = 6 * f;
      doc.nodes[1].path[0].length = 18 * f;
      doc.nodes[1].path[2].length = 18 * f;
    },
    2,
  );

  // Chain 5: Loft (2-sec) -> Shell(top) -> Extrude Cut -> Fillet
  add(
    'chain05:loft-shell-cut-fillet',
    'Loft -> Shell -> Cut -> Fillet',
    () => {
      let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-18, -14], max: [18, 14], plane: XY_PLANE });
      d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [-12, -10], max: [12, 10], plane: XY_PLANE });
      d = withNode(d, { kind: 'loft', sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 24 }] });
      let ev = evalOrThrow(d, 'chain05.loft');
      const topFace = findTopPlanarFace(ev.bodies[0]);
      d = runCmd(d, 'shell', { faces: [{ body: 0, face: topFace }], edges: [], bodies: [] }, { t: 2.5 });
      ev = evalOrThrow(d, 'chain05.shell');
      const loftRef = ev.bodies[0].ref;
      d = runCmd(d, 'box', EMPTY_SEL, { w: 8, d: 40, h: 10, x: -4, y: -20, z: 16 });
      const slotRef = lastBodyRef(d);
      d = withNode(d, { kind: 'difference', parent: loftRef, tool: slotRef });
      ev = evalOrThrow(d, 'chain05.diff');
      const botEdge = findBottomEdge(ev.bodies[0], true);
      d = runCmd(d, 'fillet', { faces: [], edges: [{ body: 0, edge: botEdge }], bodies: [] }, { r: 2 });
      return d;
    },
    (doc, f) => {
      doc.nodes[0].min = [-18 * f, -14 * f];
      doc.nodes[0].max = [18 * f, 14 * f];
      doc.nodes[1].min = [-12 * f, -10 * f];
      doc.nodes[1].max = [12 * f, 10 * f];
      doc.nodes[2].sections[1].z = 24 * f;
    },
    1,
  );

  // Chain 6: Box + Dome -> Split -> Scale(1.2x) -> Union
  add(
    'chain06:box-dome-split-scale-union',
    'Box + Dome -> Split -> Scale -> Union',
    () => {
      let d = runCmd(emptyDoc(), 'box', EMPTY_SEL, { w: 40, d: 40, h: 18, x: 0, y: 0, z: 0 });
      let ev = evalOrThrow(d, 'chain06.box');
      const topFace = findTopPlanarFace(ev.bodies[0]);
      d = runCmd(d, 'face-dome', { faces: [{ body: 0, face: topFace }], edges: [], bodies: [] }, { height: 10 });
      ev = evalOrThrow(d, 'chain06.dome');
      d = runCmd(d, 'split', { faces: [], edges: [], bodies: [0] }, { axis: 'x', at: 20, keep: 'both' });
      ev = evalOrThrow(d, 'chain06.split');
      d = runCmd(d, 'scale', { faces: [], edges: [], bodies: [0] }, { mode: 'uniform', factor: 1.15 });
      ev = evalOrThrow(d, 'chain06.scale');
      d = withNode(d, { kind: 'union', left: ev.bodies[0].ref, right: ev.bodies[1].ref });
      return d;
    },
    (doc, f) => {
      if (doc.nodes[0]?.kind === 'sketch' && doc.nodes[0].profile === 'rectangle') {
        doc.nodes[0].max = [40 * f, 40 * f];
        doc.nodes[1].height = 18 * f;
      } else if (doc.nodes[0]?.kind === 'box') {
        doc.nodes[0].max = [40 * f, 40 * f, 18 * f];
      }
    },
    1,
  );

  // Chain 7: Sheet Base -> Edge Flange -> Hem -> Cutout Hole
  add(
    'chain07:sheet-base-flange-hem-hole',
    'Sheet Base -> Flange -> Hem -> Cutout',
    () => {
      let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50], plane: XY_PLANE });
      d = runCmd(d, 'sheet-plate', { faces: [], edges: [], bodies: [], sketches: [0] }, { t: 2, bendRadius: 2, kFactor: 0.44 });
      let ev = evalOrThrow(d, 'chain07.plate');
      const edges0 = findSheetStraightEdges(ev.bodies[0]);
      if (edges0.length < 2) throw new Error('Expected >=2 straight edges on sheet plate');
      d = runCmd(d, 'sheet-flange', { faces: [], edges: [{ body: 0, edge: edges0[0] }], bodies: [] }, { length: 24, angle: 90 });
      ev = evalOrThrow(d, 'chain07.flange');
      // Pick an opposite base straight edge (far from edges0[0]) for hem
      const hemEdge = ev.bodies[0].mesh.edges.findIndex((e, idx) => {
        if (!e.straight || !e.a || !e.b) return false;
        const len = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]);
        if (len < 20 || Math.abs(e.a[2] - e.b[2]) > 1e-3 || Math.abs(e.a[2]) > 2.5) return false;
        const cmd = commandById('sheet-hem');
        return cmd.available({ doc: d, bodies: ev.bodies, selection: { faces: [], edges: [{ body: 0, edge: idx }], bodies: [] } }).ok;
      });
      if (hemEdge < 0) throw new Error('No available edge for sheet-hem');
      d = runCmd(d, 'sheet-hem', { faces: [], edges: [{ body: 0, edge: hemEdge }], bodies: [] }, { hemType: 'open', length: 8, gap: 2 });
      ev = evalOrThrow(d, 'chain07.hem');
      // Add a through cutout hole on the main plate top face
      const plateFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal && f.normal[2] > 0.9 && f.centroid && f.centroid[2] < 3);
      if (plateFace >= 0) {
        d = runCmd(d, 'hole', { faces: [{ body: 0, face: plateFace }], edges: [], bodies: [] }, { d: 10, x: 40, y: 25, through: true });
      }
      return d;
    },
    (doc, f) => {
      doc.nodes[0].max = [80 * f, 50 * f];
    },
    1,
  );

  // Chain 8: Rectangular Stock -> Hole(bore) -> Rib -> Fillet -> Chamfer
  add(
    'chain08:bracket-bore-rib-fillet-chamfer',
    'Bracket Stock -> Bore -> Rib -> Fillet -> Chamfer',
    () => {
      let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40], plane: XY_PLANE });
      d = withNode(d, { kind: 'extrude', sketch: 0, height: 14 });
      let ev = evalOrThrow(d, 'chain08.extrude');
      const topFace = findTopPlanarFace(ev.bodies[0]);
      d = runCmd(d, 'rib', { faces: [{ body: 0, face: topFace }], edges: [], bodies: [] }, { length: 30, width: 4, height: 10, x: 30, y: 20 });
      ev = evalOrThrow(d, 'chain08.rib');
      const topFace2 = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal && f.normal[2] > 0.9 && f.centroid && Math.abs(f.centroid[2] - 14) < 1);
      d = runCmd(d, 'hole', { faces: [{ body: 0, face: topFace2 >= 0 ? topFace2 : findTopPlanarFace(ev.bodies[0]) }], edges: [], bodies: [] }, { d: 8, x: 12, y: 20, through: true });
      ev = evalOrThrow(d, 'chain08.hole');
      const botEdge = findBottomEdge(ev.bodies[0], true);
      d = runCmd(d, 'fillet', { faces: [], edges: [{ body: 0, edge: botEdge }], bodies: [] }, { r: 2 });
      ev = evalOrThrow(d, 'chain08.fillet');
      const topEdge = findTopEdge(ev.bodies[0], true);
      d = runCmd(d, 'chamfer', { faces: [], edges: [{ body: 0, edge: topEdge }], bodies: [] }, { d: 1 });
      return d;
    },
    (doc, f) => {
      doc.nodes[0].max = [60 * f, 40 * f];
      doc.nodes[1].height = 14 * f;
    },
    1,
  );

  // Chain 9: Line+Arc D-Shape Sketch -> Extrude -> Chamfer -> Mirror(join) -> Hole
  add(
    'chain09:line-arc-extrude-chamfer-mirror-hole',
    'Line+Arc Sketch -> Extrude -> Chamfer -> Mirror -> Hole',
    () => {
      const dShape = [
        { kind: 'line', start: [0, 0] },
        { kind: 'arc', start: [24, 0], center: [24, 12], direction: 'ccw' },
        { kind: 'line', start: [24, 24] },
        { kind: 'line', start: [0, 24] },
      ];
      let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'loop', segments: dShape, plane: XY_PLANE });
      d = withNode(d, { kind: 'extrude', sketch: 0, height: 18 });
      let ev = evalOrThrow(d, 'chain09.extrude');
      const topEdge = findTopEdge(ev.bodies[0], true);
      d = runCmd(d, 'chamfer', { faces: [], edges: [{ body: 0, edge: topEdge }], bodies: [] }, { d: 1.5 });
      ev = evalOrThrow(d, 'chain09.chamfer');
      d = runCmd(d, 'mirror', { faces: [], edges: [], bodies: [0] }, { plane: 'yz', at: 0, result: 'combined' });
      ev = evalOrThrow(d, 'chain09.mirror');
      const topFace = findTopPlanarFace(ev.bodies[0]);
      d = runCmd(d, 'hole', { faces: [{ body: 0, face: topFace }], edges: [], bodies: [] }, { d: 8, x: 12, y: 12, through: true });
      return d;
    },
    (doc, f) => {
      doc.nodes[0].segments = [
        { kind: 'line', start: [0, 0] },
        { kind: 'arc', start: [24 * f, 0], center: [24 * f, 12 * f], direction: 'ccw' },
        { kind: 'line', start: [24 * f, 24 * f] },
        { kind: 'line', start: [0, 24 * f] },
      ];
      doc.nodes[1].height = 18 * f;
    },
    1,
  );

  // Chain 10: Tube -> Cross-Hole Cut -> Fillet(outer rim) -> Non-Uniform Scale
  add(
    'chain10:tube-crosshole-fillet-scale-nonuniform',
    'Tube -> Cross-Bore Cut -> Fillet -> Non-Uniform Scale',
    () => {
      let d = runCmd(emptyDoc(), 'tube', EMPTY_SEL, { r: 16, ri: 10, h: 32 });
      const tubeRef = lastBodyRef(d);
      d = runCmd(d, 'cylinder', EMPTY_SEL, { r: 4, h: 44, x: 0, y: 0, z: -22 });
      const pinRef = lastBodyRef(d);
      let ev = evalOrThrow(d, 'chain10.pin');
      const pinIdx = bodyIndexOf(ev.bodies, pinRef);
      d = runCmd(d, 'rotate', { faces: [], edges: [], bodies: [pinIdx] }, { axis: 'y', angle: 90 });
      ev = evalOrThrow(d, 'chain10.rot');
      d = runCmd(d, 'move', { faces: [], edges: [], bodies: [ev.bodies.length - 1] }, { x: 0, y: 0, z: 16 });
      ev = evalOrThrow(d, 'chain10.move');
      d = withNode(d, { kind: 'difference', parent: tubeRef, tool: ev.bodies[ev.bodies.length - 1].ref });
      ev = evalOrThrow(d, 'chain10.diff');
      const topEdge = findTopEdge(ev.bodies[0], false);
      d = runCmd(d, 'fillet', { faces: [], edges: [{ body: 0, edge: topEdge }], bodies: [] }, { r: 1.5 });
      ev = evalOrThrow(d, 'chain10.fillet');
      d = runCmd(d, 'scale', { faces: [], edges: [], bodies: [0] }, { mode: 'nonuniform', fx: 1, fy: 1.2, fz: 1.3 });
      return d;
    },
    (doc, f) => {
      const n0 = doc.nodes[0];
      if (n0?.kind === 'tube') {
        n0.r = 16 * f;
        n0.ri = 10 * f;
        n0.h = 32 * f;
      } else if (n0?.kind === 'sketch' && n0.profile === 'circle') {
        n0.radius = 16 * f;
        if (doc.nodes[1]?.height) doc.nodes[1].height = 32 * f;
      }
    },
    1,
  );

  // Chain 11: Base Box + Cylinder Boss Union -> Face Fillet -> Shell(bottom) -> Center Bore Hole
  add(
    'chain11:box-boss-union-facefillet-shell-hole',
    'Box + Boss Union -> Face Fillet -> Shell -> Bore',
    () => {
      let d = runCmd(emptyDoc(), 'box', EMPTY_SEL, { w: 48, d: 48, h: 12, x: -24, y: -24, z: 0 });
      const baseRef = lastBodyRef(d);
      d = runCmd(d, 'cylinder', EMPTY_SEL, { r: 14, h: 18, x: 0, y: 0, z: 12 });
      const bossRef = lastBodyRef(d);
      d = withNode(d, { kind: 'union', left: baseRef, right: bossRef });
      let ev = evalOrThrow(d, 'chain11.union');
      const plateTop = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal && f.normal[2] > 0.9 && f.centroid && Math.abs(f.centroid[2] - 12) < 1);
      const bossWall = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'cylinder');
      if (plateTop >= 0 && bossWall >= 0) {
        d = runCmd(d, 'face-fillet', { faces: [{ body: 0, face: plateTop }, { body: 0, face: bossWall }], edges: [], bodies: [] }, { r: 3 });
      }
      ev = evalOrThrow(d, 'chain11.ff');
      const botFace = findBottomPlanarFace(ev.bodies[0]);
      d = runCmd(d, 'shell', { faces: [{ body: 0, face: botFace }], edges: [], bodies: [] }, { t: 2.5 });
      ev = evalOrThrow(d, 'chain11.shell');
      const bossTop = findTopPlanarFace(ev.bodies[0]);
      d = runCmd(d, 'hole', { faces: [{ body: 0, face: bossTop }], edges: [], bodies: [] }, { d: 8, x: 0, y: 0, through: true });
      return d;
    },
    (doc, f) => {
      if (doc.nodes[0]?.kind === 'sketch' && doc.nodes[0].profile === 'rectangle') {
        doc.nodes[0].min = [-24 * f, -24 * f];
        doc.nodes[0].max = [24 * f, 24 * f];
        doc.nodes[1].height = 12 * f;
      } else if (doc.nodes[0]?.kind === 'box') {
        doc.nodes[0].min = [-24 * f, -24 * f, 0];
        doc.nodes[0].max = [24 * f, 24 * f, 12 * f];
      }
    },
    1,
  );

  // Chain 12: Closed Ellipse Sketch -> Extrude -> Draft(3°) -> Shell(top) -> Split(Y=0)
  add(
    'chain12:ellipse-extrude-draft-shell-split',
    'Ellipse -> Extrude -> Draft -> Shell -> Split',
    () => {
      const def = { center: [0, 0], rx: 22, ry: 14, angle: 0 };
      const { points, bulges } = ellipseOutline(def);
      const segs = outlineSegments(points, bulges);
      let d = withNode(emptyDoc(), {
        kind: 'sketch',
        profile: 'loop',
        segments: segs,
        outline: { points, bulges, ellipse: def },
        plane: XY_PLANE,
      });
      d = withNode(d, { kind: 'extrude', sketch: 0, height: 20 });
      let ev = evalOrThrow(d, 'chain12.extrude');
      const sideFaces = ev.bodies[0].mesh.faces
        .map((f, idx) => ({ f, idx }))
        .filter(({ f }) => !f.normal || Math.abs(f.normal[2]) < 0.2)
        .map(({ idx }) => ({ body: 0, face: idx }));
      if (sideFaces.length > 0) {
        d = runCmd(d, 'draft', { faces: sideFaces, edges: [], bodies: [] }, { angle: 3 });
      }
      ev = evalOrThrow(d, 'chain12.draft');
      const topFace = findTopPlanarFace(ev.bodies[0]);
      d = runCmd(d, 'shell', { faces: [{ body: 0, face: topFace }], edges: [], bodies: [] }, { t: 2 });
      ev = evalOrThrow(d, 'chain12.shell');
      d = runCmd(d, 'split', { faces: [], edges: [], bodies: [0] }, { axis: 'y', at: 0, keep: 'both' });
      return d;
    },
    (doc, f) => {
      const def = { center: [0, 0], rx: 22 * f, ry: 14 * f, angle: 0 };
      const { points, bulges } = ellipseOutline(def);
      doc.nodes[0].segments = outlineSegments(points, bulges);
      doc.nodes[0].outline = { points, bulges, ellipse: def };
      doc.nodes[1].height = 20 * f;
    },
    2,
  );

  return chains;
}

// ── Section 2: Unaudited Core Operations Matrix ──────────────────────────────

function buildBaseSolids() {
  const solids = [];
  const add = (id, buildFn) => solids.push({ id, buildFn });

  add('box', () => runCmd(emptyDoc(), 'box', EMPTY_SEL, { w: 36, d: 24, h: 18, x: 0, y: 0, z: 0 }));
  add('cylinder', () => runCmd(emptyDoc(), 'cylinder', EMPTY_SEL, { r: 12, h: 24 }));
  add('sphere', () => runCmd(emptyDoc(), 'sphere', EMPTY_SEL, { r: 14 }));
  add('cone', () => runCmd(emptyDoc(), 'cone', EMPTY_SEL, { r: 14, rt: 6, h: 22 }));
  add('torus', () => runCmd(emptyDoc(), 'torus', EMPTY_SEL, { R: 18, r: 5 }));
  add('slot-extrude', () => {
    const segs = slotSegments([0, 0], [20, 0], 8);
    const d = withNode(emptyDoc(), { kind: 'sketch', profile: 'loop', segments: segs, slot: { a: [0, 0], b: [20, 0], r: 8 }, plane: XY_PLANE });
    return withNode(d, { kind: 'extrude', sketch: 0, height: 16 });
  });
  add('spline-extrude', () => {
    const fit = [[0, 0], [22, -4], [32, 12], [18, 26], [-4, 16]];
    const { points, bulges } = splineOutline(fit, true);
    const segs = outlineSegments(points, bulges);
    const d = withNode(emptyDoc(), { kind: 'sketch', profile: 'loop', segments: segs, outline: { points, bulges, spline: { fit, closed: true } }, plane: XY_PLANE });
    return withNode(d, { kind: 'extrude', sketch: 0, height: 16 });
  });
  add('revolve-hub', () => {
    const d = withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[6, 0], [18, 0], [18, 8], [12, 8], [12, 20], [6, 20]], plane: XZ_PLANE });
    return withNode(d, { kind: 'revolve', sketch: 0, axis: 'y', angle: 360 });
  });
  add('bool-pocket', () => {
    let d = runCmd(emptyDoc(), 'box', EMPTY_SEL, { w: 40, d: 30, h: 20, x: 0, y: 0, z: 0 });
    const b0 = lastBodyRef(d);
    d = runCmd(d, 'cylinder', EMPTY_SEL, { r: 6, h: 30, x: 20, y: 15, z: -5 });
    const b1 = lastBodyRef(d);
    return withNode(d, { kind: 'difference', parent: b0, tool: b1 });
  });
  add('shelled-box', () => {
    const d = runCmd(emptyDoc(), 'box', EMPTY_SEL, { w: 40, d: 30, h: 20, x: 0, y: 0, z: 0 });
    const ev = evalOrThrow(d, 'shelled-box.base');
    const top = findTopPlanarFace(ev.bodies[0]);
    return runCmd(d, 'shell', { faces: [{ body: 0, face: top }], edges: [], bodies: [] }, { t: 2.5 });
  });
  return solids;
}

function buildUnauditedCases() {
  const cases = [];
  const solids = buildBaseSolids();

  const addBodyOp = (opId, solid, label, cmdId, buildOverrides, selFn = () => ({ faces: [], edges: [], bodies: [0] })) => {
    cases.push({
      id: `${opId}:${solid.id}`,
      group: opId,
      label,
      run: () => {
        const doc = solid.buildFn();
        const ev0 = evalOrThrow(doc, `${opId}:${solid.id}.base`);
        const cmd = commandById(cmdId);
        if (!cmd) return { status: 'ERR', detail: `unknown command ${cmdId}` };
        const sel = selFn(doc, ev0);
        const ctx = { doc, bodies: ev0.bodies, selection: sel };
        const avail = cmd.available(ctx);
        if (!avail.ok) return { status: 'UNAVAIL', detail: avail.reason };
        const vals = { ...(cmd.defaults ? cmd.defaults(ctx) : {}), ...(typeof buildOverrides === 'function' ? buildOverrides(doc, ev0) : buildOverrides) };
        let nextDoc;
        try {
          nextDoc = cmd.build(ctx, vals);
        } catch (err) {
          return { status: 'FP', detail: `build threw after avail=ok: ${err?.code ?? ''} ${err?.message ?? err}` };
        }
        const ev1 = evaluateDoc(nextDoc, 0);
        if (!ev1.ok) {
          return { status: 'FP', detail: `eval failed after avail=ok: ${formatEvalErr(ev1.error)}` };
        }
        const chk = checkAllStrictBreps(nextDoc, ev1);
        if (chk.invalid.length > 0) {
          return { status: 'INVALID_BREP', detail: chk.invalid.map(x => `${x.body}(${x.issues})`).join('; ') };
        }
        return { status: 'PASS', bodies: chk.count, vol: Number(chk.totalVol.toFixed(2)) };
      },
    });
  };

  for (const s of solids) {
    addBodyOp('mirror-copy', s, 'Mirror (separate copy)', 'mirror', (_d, ev) => {
      const b = ev.bodies[0].mesh.bounds;
      return { plane: 'yz', at: Number((b.min[0] - 5).toFixed(2)), result: 'separate' };
    });
    addBodyOp('mirror-join', s, 'Mirror (combined)', 'mirror', (_d, ev) => {
      const b = ev.bodies[0].mesh.bounds;
      return { plane: 'yz', at: Number((b.max[0] - 2).toFixed(2)), result: 'combined' };
    });
    addBodyOp('linear-pattern-1d', s, 'Linear Pattern 1D', 'linear-pattern', { axis: 'x', count: 3, spacing: 50 });
    addBodyOp('linear-pattern-2d', s, 'Linear Pattern 2D', 'linear-pattern', { axis: 'x', count: 2, spacing: 50, axis2: 'y', count2: 2, spacing2: 45 });
    addBodyOp('circular-pattern', s, 'Circular Pattern 4x', 'circular-pattern', { axis: 'z', count: 4, angle: 360 });
    addBodyOp('split-midplane', s, 'Split (midplane)', 'split', (_d, ev) => {
      const b = ev.bodies[0].mesh.bounds;
      const midZ = 0.5 * (b.min[2] + b.max[2]);
      return { axis: 'z', at: midZ, keep: 'both' };
    });
    addBodyOp('split-oblique', s, 'Split (45° mitre)', 'split', (_d, ev) => {
      const b = ev.bodies[0].mesh.bounds;
      const cx = 0.5 * (b.min[0] + b.max[0]);
      const cz = 0.5 * (b.min[2] + b.max[2]);
      const inv = 1 / Math.SQRT2;
      return { axis: 'n', nx: 1, ny: 0, nz: 1, at: Number((cx * inv + cz * inv).toFixed(3)), outputSide: 'both' };
    });
    addBodyOp('scale-uniform', s, 'Scale (1.5x uniform)', 'scale', { mode: 'uniform', factor: 1.5 });
    addBodyOp('scale-nonuniform', s, 'Scale ([1, 1.5, 2])', 'scale', { mode: 'nonuniform', fx: 1, fy: 1.5, fz: 2 });
    addBodyOp('move', s, 'Move (+15, -8, +10)', 'move', { x: 15, y: -8, z: 10 });
    addBodyOp('rotate', s, 'Rotate (35° Z)', 'rotate', { axis: 'z', angle: 35 });
    cases.push({
      id: `align-floor:${s.id}`,
      group: 'align-floor',
      label: 'Align (drop elevated body to floor)',
      run: () => {
        let doc = s.buildFn();
        doc = runCmd(doc, 'move', { faces: [], edges: [], bodies: [0] }, { x: 0, y: 0, z: 18 });
        const ev0 = evalOrThrow(doc, `align-floor:${s.id}.elev`);
        const cmd = commandById('align');
        const ctx = { doc, bodies: ev0.bodies, selection: { faces: [], edges: [], bodies: [0] } };
        const avail = cmd.available(ctx);
        if (!avail.ok) return { status: 'UNAVAIL', detail: avail.reason };
        const vals = { ...(cmd.defaults ? cmd.defaults(ctx) : {}), target: 'floor', gap: 0 };
        let nextDoc;
        try { nextDoc = cmd.build(ctx, vals); } catch (err) { return { status: 'FP', detail: `build threw: ${err?.code ?? ''} ${err?.message ?? err}` }; }
        const ev1 = evaluateDoc(nextDoc, 0);
        if (!ev1.ok) return { status: 'FP', detail: `eval failed: ${ev1.error?.code ?? ''} ${ev1.error?.message ?? ''}` };
        const chk = checkAllStrictBreps(nextDoc, ev1);
        return chk.invalid.length ? { status: 'INVALID_BREP', detail: chk.invalid[0].issues } : { status: 'PASS', bodies: chk.count, vol: Number(chk.totalVol.toFixed(2)) };
      },
    });
  }

  // Align face-to-face mate (2 bodies)
  cases.push({
    id: 'align-face-mate:box-on-box',
    group: 'align-face',
    label: 'Align planar face mate',
    run: () => {
      let d = runCmd(emptyDoc(), 'box', EMPTY_SEL, { w: 40, d: 40, h: 12, x: 0, y: 0, z: 0 });
      d = runCmd(d, 'box', EMPTY_SEL, { w: 16, d: 16, h: 16, x: 60, y: 10, z: 30 });
      const ev0 = evalOrThrow(d, 'align-face.base');
      const srcBot = findBottomPlanarFace(ev0.bodies[1]);
      const dstTop = findTopPlanarFace(ev0.bodies[0]);
      const cmd = commandById('align');
      const sel = { faces: [{ body: 1, face: srcBot }], edges: [], bodies: [] };
      const ctx = { doc: d, bodies: ev0.bodies, selection: sel };
      const avail = cmd.available(ctx);
      if (!avail.ok) return { status: 'UNAVAIL', detail: avail.reason };
      const vals = cmd.onPick ? cmd.onPick(ctx, { ...cmd.defaults(ctx), target: 'face' }, { face: { body: 0, face: dstTop } }) : { ...cmd.defaults(ctx), target: 'floor' };
      const nextDoc = cmd.build(ctx, vals);
      const ev1 = evaluateDoc(nextDoc, 0);
      if (!ev1.ok) return { status: 'FP', detail: ev1.error?.message };
      const chk = checkAllStrictBreps(nextDoc, ev1);
      return chk.invalid.length ? { status: 'INVALID_BREP', detail: chk.invalid[0].issues } : { status: 'PASS', bodies: chk.count };
    },
  });

  // Replace Face across 4 supported sources onto tilted wedge plane
  const rfSources = [
    ['box-top', () => {
      const d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30], plane: XY_PLANE });
      return withNode(d, { kind: 'extrude', sketch: 0, height: 20 });
    }],
    ['cyl-top', () => {
      const d = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [15, 15], radius: 12, plane: XY_PLANE });
      return withNode(d, { kind: 'extrude', sketch: 0, height: 20 });
    }],
    ['poly-top', () => {
      const d = withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[0, 0], [30, 0], [26, 28], [4, 24]], plane: XY_PLANE });
      return withNode(d, { kind: 'extrude', sketch: 0, height: 20 });
    }],
    ['drafted-top', () => {
      let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30], plane: XY_PLANE });
      d = withNode(d, { kind: 'extrude', sketch: 0, height: 20 });
      const ev = evalOrThrow(d, 'rf.draft.base');
      const side = findSidePlanarFace(ev.bodies[0]);
      return runCmd(d, 'draft', { faces: [{ body: 0, face: side }], edges: [], bodies: [] }, { angle: 5 });
    }],
  ];
  for (const [name, mkSrc] of rfSources) {
    cases.push({
      id: `replace-face:${name}`,
      group: 'replace-face',
      label: `Replace face (${name})`,
      run: () => {
        let d = mkSrc();
        // Add tilted wedge above the solid as reference target plane
        d = runCmd(d, 'wedge', EMPTY_SEL, { w: 40, d: 40, h: 12, x: -5, y: -5, z: 24 });
        const ev0 = evalOrThrow(d, `rf:${name}.base`);
        const srcTop = findTopPlanarFace(ev0.bodies[0]);
        const tiltedFace = ev0.bodies[1].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal && Math.abs(f.normal[2]) > 0.2 && Math.abs(f.normal[2]) < 0.98);
        if (srcTop < 0 || tiltedFace < 0) return { status: 'UNAVAIL', detail: 'missing source or tilted plane' };
        const cmd = commandById('replace-face');
        const ctx = { doc: d, bodies: ev0.bodies, selection: { faces: [{ body: 0, face: srcTop }], edges: [], bodies: [] } };
        const avail = cmd.available(ctx);
        if (!avail.ok) return { status: 'UNAVAIL', detail: avail.reason };
        const vals = cmd.onPick(ctx, {}, { face: { body: 1, face: tiltedFace } });
        let nextDoc;
        try { nextDoc = cmd.build(ctx, vals); } catch (e) { return { status: 'FP', detail: `build threw: ${e.message}` }; }
        const ev1 = evaluateDoc(nextDoc, 0);
        if (!ev1.ok) return { status: 'FP', detail: `eval failed: ${ev1.error?.code} ${ev1.error?.message}` };
        const chk = checkAllStrictBreps(nextDoc, ev1);
        return chk.invalid.length ? { status: 'INVALID_BREP', detail: chk.invalid[0].issues } : { status: 'PASS', bodies: chk.count };
      },
    });
  }

  // Thicken on 6 open sheet families (surface-extrude planar, surface-extrude curved arc, surface-revolve, surface-loft, surface-sweep, ruled-surface)
  const openLineCurve = (pts) => ({
    degree: 1,
    knots: [0, 0, ...Array.from({ length: Math.max(0, pts.length - 2) }, (_, i) => (i + 1) / (pts.length - 1)), 1, 1],
    controlPoints: pts.map(([x, y]) => [x, y, 0]),
    weights: pts.map(() => 1),
  });
  const openSheets = [
    ['surface-extrude-line', () => {
      const d = withNode(emptyDoc(), { kind: 'sketch', profile: 'curve', closed: false, curves: [openLineCurve([[0, 0], [30, 0], [30, 20]])], plane: XY_PLANE });
      return runCmd(d, 'surface-extrude', { faces: [], edges: [], bodies: [], sketches: [0] }, { distance: 18 });
    }],
    ['surface-extrude-arc', () => {
      const d = withNode(emptyDoc(), {
        kind: 'sketch', profile: 'curve', closed: false,
        curves: [{ degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[0, 0, 0], [10, 12, 0], [22, 12, 0], [32, 0, 0]], weights: [1, 1, 1, 1] }],
        plane: XY_PLANE,
      });
      return runCmd(d, 'surface-extrude', { faces: [], edges: [], bodies: [], sketches: [0] }, { distance: 18 });
    }],
    ['surface-revolve-180', () => {
      const d = withNode(emptyDoc(), { kind: 'sketch', profile: 'curve', closed: false, curves: [openLineCurve([[10, 0], [18, 10], [14, 22]])], plane: XZ_PLANE });
      return runCmd(d, 'surface-revolve', { faces: [], edges: [], bodies: [], sketches: [0] }, { angle: 180 });
    }],
    ['surface-loft', () => {
      let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'curve', closed: false, curves: [{ degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, 0, 0], [20, 6, 0], [40, 0, 0]], weights: [1, 1, 1] }], plane: XY_PLANE });
      d = withNode(d, { kind: 'sketch', profile: 'curve', closed: false, curves: [{ degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, 0, 0], [20, -6, 0], [40, 0, 0]], weights: [1, 1, 1] }], plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
      return runCmd(d, 'surface-loft', { faces: [], edges: [], bodies: [], sketches: [0, 1] }, {});
    }],
    ['surface-sweep', () => {
      let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'curve', closed: false, curves: [{ degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[-8, 0, 0], [0, 5, 0], [8, 0, 0]], weights: [1, 1, 1] }], plane: XY_PLANE });
      d = withNode(d, { kind: 'sketch', profile: 'curve', closed: false, curves: [{ degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, 0, 0], [0, 16, 0], [14, 28, 0]], weights: [1, 1, 1] }], plane: XZ_PLANE });
      return runCmd(d, 'surface-sweep', { faces: [], edges: [], bodies: [], sketches: [0, 1] }, {});
    }],
    ['ruled-surface', () => {
      const d = runCmd(emptyDoc(), 'box', EMPTY_SEL, { w: 30, d: 20, h: 12, x: 0, y: 0, z: 0 });
      const ev = evalOrThrow(d, 'ruled.base');
      const e0 = findTopEdge(ev.bodies[0], true);
      return runCmd(d, 'ruled-surface', { faces: [], edges: [{ body: 0, edge: e0 }], bodies: [] }, { length: 14, mode: 'normal' });
    }],
  ];
  for (const [name, mkSheet] of openSheets) {
    cases.push({
      id: `thicken:${name}`,
      group: 'thicken',
      label: `Thicken (${name})`,
      run: () => {
        const d = mkSheet();
        const ev0 = evalOrThrow(d, `thicken:${name}.base`);
        const sheetIdx = ev0.bodies.findIndex(b => b.ref.side === 'surface' || b.sheet);
        const bi = sheetIdx >= 0 ? sheetIdx : ev0.bodies.length - 1;
        const cmd = commandById('thicken');
        const ctx = { doc: d, bodies: ev0.bodies, selection: { faces: [], edges: [], bodies: [bi] } };
        const avail = cmd.available(ctx);
        if (!avail.ok) return { status: 'UNAVAIL', detail: avail.reason };
        const vals = { ...(cmd.defaults ? cmd.defaults(ctx) : {}), t: 2.5 };
        let nextDoc;
        try { nextDoc = cmd.build(ctx, vals); } catch (e) { return { status: 'FP', detail: `build threw: ${e.message}` }; }
        const ev1 = evaluateDoc(nextDoc, 0);
        if (!ev1.ok) return { status: 'FP', detail: `eval failed: ${ev1.error?.code} ${ev1.error?.message}` };
        const chk = checkAllStrictBreps(nextDoc, ev1);
        return chk.invalid.length ? { status: 'INVALID_BREP', detail: chk.invalid[0].issues } : { status: 'PASS', bodies: chk.count, vol: Number(chk.totalVol.toFixed(2)) };
      },
    });
  }

  // Revolve 180° & 360° across 4 profile families
  const revCases = [
    ['rect-180', () => withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [8, 0], max: [20, 18], plane: XZ_PLANE }), 180],
    ['rect-360', () => withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [8, 0], max: [20, 18], plane: XZ_PLANE }), 360],
    ['poly-180', () => withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[6, 0], [18, 0], [18, 8], [12, 8], [12, 20], [6, 20]], plane: XZ_PLANE }), 180],
    ['circle-360-torus', () => withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [16, 0], radius: 5, plane: XZ_PLANE }), 360],
    ['line-arc-360', () => withNode(emptyDoc(), {
      kind: 'sketch', profile: 'loop', plane: XZ_PLANE,
      segments: [
        { kind: 'line', start: [6, 0] },
        { kind: 'line', start: [16, 0] },
        { kind: 'arc', start: [16, 8], center: [16, 13], direction: 'ccw' },
        { kind: 'line', start: [16, 18] },
        { kind: 'line', start: [6, 18] },
      ],
    }), 360],
  ];
  for (const [name, mkSk, angle] of revCases) {
    cases.push({
      id: `revolve:${name}`,
      group: 'revolve',
      label: `Revolve (${name})`,
      run: () => {
        let d = mkSk();
        d = withNode(d, { kind: 'revolve', sketch: 0, axis: 'y', angle });
        const ev = evaluateDoc(d, 0);
        if (!ev.ok) return { status: 'FP', detail: `${ev.error?.code}: ${ev.error?.message}` };
        const chk = checkAllStrictBreps(d, ev);
        return chk.invalid.length ? { status: 'INVALID_BREP', detail: chk.invalid[0].issues } : { status: 'PASS', bodies: chk.count, vol: Number(chk.totalVol.toFixed(2)) };
      },
    });
  }

  // Sweep / Pipe (3D multi-bend path, sharp 3D elbow after arc, closed planar loop)
  const sweepCases = [
    ['3d-multi-bend-circle', () => {
      const d = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4, plane: XY_PLANE });
      return withNode(d, {
        kind: 'sweep', sketch: 0,
        path: [
          { kind: 'straight', length: 16 },
          { kind: 'bend', radius: 10, angle: 90, toward: 'x' },
          { kind: 'straight', length: 14 },
          { kind: 'bend', radius: 10, angle: 90, toward: 'y' },
          { kind: 'straight', length: 16 },
        ],
      });
    }],
    ['3d-multi-bend-rect', () => {
      const d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-3, -2], max: [3, 2], plane: XY_PLANE });
      return withNode(d, {
        kind: 'sweep', sketch: 0,
        path: [
          { kind: 'straight', length: 14 },
          { kind: 'bend', radius: 10, angle: 90, toward: 'x' },
          { kind: 'straight', length: 14 },
        ],
      });
    }],
    ['closed-planar-rounded-rect', () => {
      const d = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3, plane: XZ_PLANE });
      return withNode(d, {
        kind: 'sweep', sketch: 0,
        path: [
          { kind: 'straight', length: 24 },
          { kind: 'bend', radius: 8, angle: 90, toward: 'x' },
          { kind: 'straight', length: 16 },
          { kind: 'bend', radius: 8, angle: 90, toward: '-y' },
          { kind: 'straight', length: 24 },
          { kind: 'bend', radius: 8, angle: 90, toward: '-x' },
          { kind: 'straight', length: 16 },
          { kind: 'bend', radius: 8, angle: 90, toward: 'y' },
        ],
      });
    }],
  ];
  for (const [name, mkSweep] of sweepCases) {
    cases.push({
      id: `sweep:${name}`,
      group: 'sweep',
      label: `Sweep (${name})`,
      run: () => {
        const d = mkSweep();
        const ev = evaluateDoc(d, 0);
        if (!ev.ok) return { status: 'FP', detail: `${ev.error?.code}: ${ev.error?.message}` };
        const chk = checkAllStrictBreps(d, ev);
        return chk.invalid.length ? { status: 'INVALID_BREP', detail: chk.invalid[0].issues } : { status: 'PASS', bodies: chk.count, vol: Number(chk.totalVol.toFixed(2)) };
      },
    });
  }

  // Loft (2-sec rect-to-rect, 2-sec rect-to-circle, 3-sec, 4-sec)
  const loftCases = [
    ['2sec-rect-to-rect', () => {
      let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-16, -12], max: [16, 12], plane: XY_PLANE });
      d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [-8, -6], max: [8, 6], plane: XY_PLANE });
      return withNode(d, { kind: 'loft', sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 24 }] });
    }],
    ['2sec-rect-to-circle', () => {
      let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-14, -14], max: [14, 14], plane: XY_PLANE });
      d = withNode(d, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: XY_PLANE });
      return withNode(d, { kind: 'loft', sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 24 }] });
    }],
    ['3sec-vase-circles', () => {
      let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12, plane: XY_PLANE });
      d = withNode(d, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 18, plane: XY_PLANE });
      d = withNode(d, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 9, plane: XY_PLANE });
      return withNode(d, { kind: 'loft', sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 14 }, { sketch: 2, z: 28 }] });
    }],
    ['4sec-organic-rects', () => {
      let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-14, -10], max: [14, 10], plane: XY_PLANE });
      d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [-18, -12], max: [18, 12], plane: XY_PLANE });
      d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [-10, -8], max: [10, 8], plane: XY_PLANE });
      d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [-13, -9], max: [13, 9], plane: XY_PLANE });
      return withNode(d, { kind: 'loft', sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 10 }, { sketch: 2, z: 20 }, { sketch: 3, z: 32 }] });
    }],
  ];
  for (const [name, mkLoft] of loftCases) {
    cases.push({
      id: `loft:${name}`,
      group: 'loft',
      label: `Loft (${name})`,
      run: () => {
        const d = mkLoft();
        const ev = evaluateDoc(d, 0);
        if (!ev.ok) return { status: 'FP', detail: `${ev.error?.code}: ${ev.error?.message}` };
        const chk = checkAllStrictBreps(d, ev);
        return chk.invalid.length ? { status: 'INVALID_BREP', detail: chk.invalid[0].issues } : { status: 'PASS', bodies: chk.count, vol: Number(chk.totalVol.toFixed(2)) };
      },
    });
  }

  return cases;
}

// ── Worker Execution Mode (per-case isolated child process) ──────────────────

async function runChainCase(chainId) {
  const chain = buildChains().find(c => c.id === chainId);
  if (!chain) throw new Error(`Unknown chain ${chainId}`);
  const out = {
    id: chain.id,
    desc: chain.desc,
    nominal: 'FAIL',
    tnpPlus20: 'SKIP',
    tnpMinus15: 'SKIP',
    bcadRoundtrip: 'SKIP',
    details: [],
  };

  let doc;
  try {
    doc = chain.buildFn();
  } catch (err) {
    out.nominal = 'BUILD_ERR';
    out.details.push(`nominal build: ${err?.code ?? ''} ${err?.message ?? err}`);
    return out;
  }

  const ev0 = evaluateDoc(doc, 0);
  if (!ev0.ok) {
    out.nominal = 'EVAL_ERR';
    out.details.push(`nominal eval: ${formatEvalErr(ev0.error)}`);
    return out;
  }
  const chk0 = checkAllStrictBreps(doc, ev0);
  if (chk0.invalid.length > 0) {
    out.nominal = 'INVALID_BREP';
    out.details.push(`nominal invalid brep: ${chk0.invalid.map(x => `${x.body}(${x.issues})`).join('; ')}`);
  } else if (chk0.count !== chain.expectedBodies) {
    out.nominal = 'BODY_COUNT';
    out.details.push(`nominal bodies=${chk0.count}, expected ${chain.expectedBodies}`);
  } else {
    out.nominal = 'PASS';
  }
  out.nominalVol = Number(chk0.totalVol.toFixed(2));
  out.nominalBodies = chk0.count;

  // TNP +20%
  try {
    const docP = mutateUpstream(doc, 1.2, chain.mutateFn);
    const evP = evaluateDoc(docP, 0);
    if (!evP.ok) {
      out.tnpPlus20 = 'EVAL_ERR';
      out.details.push(`+20% eval: ${formatEvalErr(evP.error)}`);
    } else {
      const chkP = checkAllStrictBreps(docP, evP);
      if (chkP.invalid.length > 0) {
        out.tnpPlus20 = 'INVALID_BREP';
        out.details.push(`+20% invalid brep: ${chkP.invalid[0].issues}`);
      } else if (chkP.count !== chain.expectedBodies) {
        out.tnpPlus20 = 'BODY_COUNT';
        out.details.push(`+20% bodies=${chkP.count}, expected ${chain.expectedBodies}`);
      } else {
        out.tnpPlus20 = 'PASS';
        out.plus20Vol = Number(chkP.totalVol.toFixed(2));
      }
    }
  } catch (err) {
    out.tnpPlus20 = 'ERR';
    out.details.push(`+20% threw: ${err?.message ?? err}`);
  }

  // TNP -15%
  try {
    const docM = mutateUpstream(doc, 0.85, chain.mutateFn);
    const evM = evaluateDoc(docM, 0);
    if (!evM.ok) {
      out.tnpMinus15 = 'EVAL_ERR';
      out.details.push(`-15% eval: ${formatEvalErr(evM.error)}`);
    } else {
      const chkM = checkAllStrictBreps(docM, evM);
      if (chkM.invalid.length > 0) {
        out.tnpMinus15 = 'INVALID_BREP';
        out.details.push(`-15% invalid brep: ${chkM.invalid[0].issues}`);
      } else if (chkM.count !== chain.expectedBodies) {
        out.tnpMinus15 = 'BODY_COUNT';
        out.details.push(`-15% bodies=${chkM.count}, expected ${chain.expectedBodies}`);
      } else {
        out.tnpMinus15 = 'PASS';
        out.minus15Vol = Number(chkM.totalVol.toFixed(2));
      }
    }
  } catch (err) {
    out.tnpMinus15 = 'ERR';
    out.details.push(`-15% threw: ${err?.message ?? err}`);
  }

  // .bcad binary container roundtrip
  try {
    const bytes = encodeStudioFile(doc);
    const decoded = await readStudioFile(bytes);
    if ('error' in decoded) {
      out.bcadRoundtrip = 'DECODE_ERR';
      out.details.push(`.bcad decode: ${decoded.error}`);
    } else {
      const evR = evaluateDoc(decoded.doc, 0);
      if (!evR.ok) {
        out.bcadRoundtrip = 'EVAL_ERR';
        out.details.push(`.bcad re-eval: ${evR.error?.code} ${evR.error?.message}`);
      } else {
        const chkR = checkAllStrictBreps(decoded.doc, evR);
        const volDiff = Math.abs(chkR.totalVol - chk0.totalVol);
        if (chkR.invalid.length > 0) {
          out.bcadRoundtrip = 'INVALID_BREP';
          out.details.push(`.bcad invalid brep: ${chkR.invalid[0].issues}`);
        } else if (chkR.count !== chk0.count || volDiff > 1e-3) {
          out.bcadRoundtrip = 'DRIFT';
          out.details.push(`.bcad drift: bodies ${chkR.count} vs ${chk0.count}, volDiff=${volDiff}`);
        } else {
          out.bcadRoundtrip = 'PASS';
        }
      }
    }
  } catch (err) {
    out.bcadRoundtrip = 'ERR';
    out.details.push(`.bcad threw: ${err?.message ?? err}`);
  }

  return out;
}

function runOpCase(caseId) {
  const c = buildUnauditedCases().find(x => x.id === caseId);
  if (!c) throw new Error(`Unknown op case ${caseId}`);
  try {
    return { id: c.id, group: c.group, ...c.run() };
  } catch (err) {
    return { id: c.id, group: c.group, status: 'CRASH', detail: String(err?.message ?? err) };
  }
}

// ── Orchestrator (spawns isolated child per batch/item with hang timeout) ────

function runWorker(bundlePath, args, timeoutMs = 15000) {
  const self = fileURLToPath(import.meta.url);
  return new Promise(resolve => {
    const child = spawn(process.execPath, [self, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, __CAD_MODEL_BUNDLE: bundlePath },
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('close', code => {
      clearTimeout(timer);
      if (timedOut) return resolve({ ok: false, hang: true, error: `HANG > ${timeoutMs}ms` });
      if (code !== 0) return resolve({ ok: false, hang: false, error: (stderr || stdout).trim().slice(0, 400) });
      try {
        const lines = stdout.trim().split('\n');
        const jsonLine = lines[lines.length - 1];
        resolve({ ok: true, data: JSON.parse(jsonLine) });
      } catch {
        resolve({ ok: false, hang: false, error: `Non-JSON stdout: ${stdout.slice(0, 300)}` });
      }
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--worker-chain') {
    await loadRuntime(process.env.__CAD_MODEL_BUNDLE);
    const res = await runChainCase(args[1]);
    console.log(JSON.stringify(res));
    return;
  }
  if (args[0] === '--worker-op') {
    await loadRuntime(process.env.__CAD_MODEL_BUNDLE);
    const res = runOpCase(args[1]);
    console.log(JSON.stringify(res));
    return;
  }

  const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const { build } = await import('esbuild');
  const tmpDir = mkdtempSync(join(tmpdir(), 'cad-phase2-audit-'));
  const bundlePath = join(tmpDir, 'cad-model-runtime.mjs');
  await build({
    stdin: {
      contents: `
        export { checkBrep, brepVolume } from '@barocss/cad';
        export { commandById } from './src/app.ts';
        export { evaluateDoc, partSnapshot } from './src/engine.ts';
        export { emptyDoc, encodeStudioFile, readStudioFile, withNode } from './src/doc.ts';
        export { outlineSegments, slotSegments } from './src/sketch.ts';
        export { ellipseOutline } from './src/sketch/ellipse.ts';
        export { splineOutline } from './src/sketch/spline.ts';
      `,
      resolveDir: pkgRoot,
      loader: 'ts',
    },
    outfile: bundlePath,
    bundle: true,
    platform: 'node',
    format: 'esm',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });

  try {
    await loadRuntime(bundlePath);
    const chains = buildChains();
    const opCases = buildUnauditedCases();
    const chainResults = [];
    const opResults = [];

    console.log(`\n=== PHASE 2 AUDIT PART 1: ${chains.length} MULTI-STEP CHAINS + TNP (+20% / -15%) + .BCAD ROUNDTRIP ===`);
    for (const ch of chains) {
      const t0 = Date.now();
      const r = await runWorker(bundlePath, ['--worker-chain', ch.id], 25000);
      const ms = Date.now() - t0;
      const rec = r.ok
        ? { ...r.data, ms }
        : { id: ch.id, desc: ch.desc, nominal: r.hang ? 'HANG' : 'CRASH', tnpPlus20: 'SKIP', tnpMinus15: 'SKIP', bcadRoundtrip: 'SKIP', details: [r.error], ms };
      chainResults.push(rec);
      const pad = (s, n) => String(s).padEnd(n);
      console.log(
        `  ${pad(rec.id, 46)} nom=${pad(rec.nominal, 12)} +20%=${pad(rec.tnpPlus20, 12)} -15%=${pad(rec.tnpMinus15, 12)} bcad=${pad(rec.bcadRoundtrip, 10)} (${ms}ms)`,
      );
      if (rec.details?.length) {
        for (const d of rec.details) console.log(`      -> ${d}`);
      }
    }

    console.log(`\n=== PHASE 2 AUDIT PART 2: ${opCases.length} UNAUDITED CORE OPERATIONS MATRIX ===`);
    const concurrency = 4;
    let nextIdx = 0;
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (nextIdx < opCases.length) {
          const i = nextIdx++;
          const c = opCases[i];
          const t0 = Date.now();
          const r = await runWorker(bundlePath, ['--worker-op', c.id], 20000);
          const ms = Date.now() - t0;
          opResults[i] = r.ok
            ? { ...r.data, ms }
            : { id: c.id, group: c.group, status: r.hang ? 'HANG' : 'CRASH', detail: r.error, ms };
        }
      }),
    );

    const byGroup = new Map();
    for (const r of opResults) {
      const g = byGroup.get(r.group) ?? { PASS: 0, UNAVAIL: 0, FP: 0, INVALID_BREP: 0, HANG: 0, CRASH: 0, total: 0, fails: [] };
      g.total++;
      g[r.status] = (g[r.status] ?? 0) + 1;
      if (r.status !== 'PASS' && r.status !== 'UNAVAIL') g.fails.push(r);
      byGroup.set(r.group, g);
    }

    console.log('\nGroup                 Total  PASS  UNAVAIL   FP  INVALID  HANG  CRASH');
    console.log('--------------------  -----  ----  -------  ---  -------  ----  -----');
    let totPass = 0; let totUnavail = 0; let totFP = 0; let totInvalid = 0; let totHang = 0; let totCrash = 0;
    for (const [grp, g] of byGroup) {
      totPass += g.PASS; totUnavail += g.UNAVAIL; totFP += g.FP; totInvalid += g.INVALID_BREP; totHang += g.HANG; totCrash += g.CRASH;
      console.log(
        `${grp.padEnd(20)}  ${String(g.total).padStart(5)}  ${String(g.PASS).padStart(4)}  ${String(g.UNAVAIL).padStart(7)}  ${String(g.FP).padStart(3)}  ${String(g.INVALID_BREP).padStart(7)}  ${String(g.HANG).padStart(4)}  ${String(g.CRASH).padStart(5)}`,
      );
    }
    console.log('--------------------  -----  ----  -------  ---  -------  ----  -----');
    console.log(
      `${'TOTAL'.padEnd(20)}  ${String(opResults.length).padStart(5)}  ${String(totPass).padStart(4)}  ${String(totUnavail).padStart(7)}  ${String(totFP).padStart(3)}  ${String(totInvalid).padStart(7)}  ${String(totHang).padStart(4)}  ${String(totCrash).padStart(5)}`,
    );

    const nonPass = opResults.filter(r => r.status !== 'PASS' && r.status !== 'UNAVAIL');
    if (nonPass.length > 0) {
      console.log(`\n=== NON-PASS DETAILS (${nonPass.length}) ===`);
      for (const r of nonPass) {
        console.log(`  [${r.status}] ${r.id}: ${r.detail}`);
      }
    }

    const chainNomPass = chainResults.filter(c => c.nominal === 'PASS').length;
    const chainP20Pass = chainResults.filter(c => c.tnpPlus20 === 'PASS').length;
    const chainM15Pass = chainResults.filter(c => c.tnpMinus15 === 'PASS').length;
    const chainBcadPass = chainResults.filter(c => c.bcadRoundtrip === 'PASS').length;
    console.log(`\n=== SCORECARD SUMMARY ===`);
    console.log(`Chains (${chains.length}): Nominal ${chainNomPass}/${chains.length} | TNP +20% ${chainP20Pass}/${chains.length} | TNP -15% ${chainM15Pass}/${chains.length} | .bcad RT ${chainBcadPass}/${chains.length}`);
    console.log(`Unaudited Ops (${opResults.length}): PASS=${totPass}, UNAVAIL=${totUnavail}, FP=${totFP}, INVALID_BREP=${totInvalid}, HANG=${totHang}, CRASH=${totCrash}`);
  } finally {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

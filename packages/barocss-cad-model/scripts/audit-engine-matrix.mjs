#!/usr/bin/env node
/**
 * Automated Engine x Operation Capability Matrix Audit (#137).
 * Exercises the EXACT cad-studio pipeline: commandById -> available -> defaults -> build -> evaluateDoc -> checkBrep(strict).
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkBrep } from '@barocss/cad';
import {
  commandById,
} from '../dist/app.js';
import {
  evaluateDoc,
  partSnapshot,
} from '../dist/engine.js';
import {
  emptyDoc,
  withNode,
} from '../dist/doc.js';
import {
  outlineSegments,
  slotSegments,
} from '../dist/sketch.js';
import {
  ellipseOutline,
} from '../dist/sketch/ellipse.js';
import {
  splineOutline,
} from '../dist/sketch/spline.js';

const EMPTY_SEL = { faces: [], edges: [], bodies: [] };
const XY_PLANE = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
const XZ_PLANE = { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
const TOP20_PLANE = { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] };

function runCmd(doc, id, sel, overrides = {}) {
  const ev = evaluateDoc(doc, 0);
  if (!ev.ok) throw new Error(`Base doc invalid before ${id}: ${ev.error?.message}`);
  const cmd = commandById(id);
  if (!cmd) throw new Error(`Unknown command: ${id}`);
  const ctx = { doc, bodies: ev.bodies, selection: sel };
  const avail = cmd.available(ctx);
  if (!avail.ok) throw new Error(`Command ${id} unavailable: ${avail.reason}`);
  const vals = { ...(cmd.defaults ? cmd.defaults(ctx) : {}), ...overrides };
  return cmd.build(ctx, vals);
}

function makeBox(doc, w, d, h, x = 0, y = 0, z = 0) {
  return runCmd(doc, 'box', EMPTY_SEL, { w, d, h, x, y, z });
}

function makeCyl(doc, r, h, x = 0, y = 0, z = 0) {
  return runCmd(doc, 'cylinder', EMPTY_SEL, { r, h, x, y, z });
}

function lastBodyRef(doc) {
  return { node: doc.nodes.length - 1, side: 'solid' };
}

function findTopFace(body) {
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

function findSideFace(body) {
  for (let i = 0; i < body.mesh.faces.length; i++) {
    const f = body.mesh.faces[i];
    if (f.kind === 'plane' && f.normal && Math.abs(f.normal[2]) < 0.1) return i;
  }
  return -1;
}

function findTopStraightEdge(body) {
  let best = -1;
  let bestZ = -Infinity;
  for (let i = 0; i < body.mesh.edges.length; i++) {
    const e = body.mesh.edges[i];
    if (!e.straight || !e.a || !e.b) continue;
    const zMid = 0.5 * (e.a[2] + e.b[2]);
    if (Math.abs(e.a[2] - e.b[2]) < 1e-3 && zMid > bestZ) {
      bestZ = zMid;
      best = i;
    }
  }
  return best;
}

function buildRows() {
  const rows = [];
  const add = (id, group, buildFn) => rows.push({ id, group, buildFn });

  // Group A — Primitives (10)
  add('prim:box', 'Primitives', () => makeBox(emptyDoc(), 40, 30, 20));
  add('prim:cylinder', 'Primitives', () => makeCyl(emptyDoc(), 12, 24));
  add('prim:sphere', 'Primitives', () => runCmd(emptyDoc(), 'sphere', EMPTY_SEL, { r: 14 }));
  add('prim:cone', 'Primitives', () => runCmd(emptyDoc(), 'cone', EMPTY_SEL, { r: 14, rt: 6, h: 22 }));
  add('prim:torus', 'Primitives', () => runCmd(emptyDoc(), 'torus', EMPTY_SEL, { R: 18, r: 5 }));
  add('prim:prism6', 'Primitives', () => runCmd(emptyDoc(), 'prism', EMPTY_SEL, { n: 6, s: 24, h: 20 }));
  add('prim:prism24', 'Primitives', () => runCmd(emptyDoc(), 'prism', EMPTY_SEL, { n: 24, s: 24, h: 20 }));
  add('prim:tube', 'Primitives', () => runCmd(emptyDoc(), 'tube', EMPTY_SEL, { r: 14, ri: 8, h: 24 }));
  add('prim:wedge', 'Primitives', () => runCmd(emptyDoc(), 'wedge', EMPTY_SEL, { w: 40, d: 30, h: 20 }));
  add('prim:capsule', 'Primitives', () => runCmd(emptyDoc(), 'capsule', EMPTY_SEL, { r: 10, h: 30 }));

  // Group B — 2D Sketch Extrusions (7)
  add('sketch:rect', '2D Sketch', () => {
    let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30], plane: XY_PLANE });
    return withNode(d, { kind: 'extrude', sketch: 0, height: 20 });
  });
  add('sketch:circle', '2D Sketch', () => {
    let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12, plane: XY_PLANE });
    return withNode(d, { kind: 'extrude', sketch: 0, height: 20 });
  });
  add('sketch:slot', '2D Sketch', () => {
    const segs = slotSegments([0, 0], [20, 0], 8);
    let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'loop', segments: segs, slot: { a: [0, 0], b: [20, 0], r: 8 }, plane: XY_PLANE });
    return withNode(d, { kind: 'extrude', sketch: 0, height: 16 });
  });
  add('sketch:line-arc', '2D Sketch', () => {
    const segs = [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [24, 0] },
      { kind: 'arc', start: [24, 20], center: [24, 10], direction: 'ccw' },
      { kind: 'line', start: [0, 20] },
    ];
    // Fix arc start/end ordering: bottom-right (24,0) -> top-right (24,20) ccw arc around (24,10)
    const dShape = [
      { kind: 'line', start: [0, 0] },
      { kind: 'arc', start: [24, 0], center: [24, 10], direction: 'ccw' },
      { kind: 'line', start: [24, 20] },
      { kind: 'line', start: [0, 20] },
    ];
    let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'loop', segments: dShape, plane: XY_PLANE });
    return withNode(d, { kind: 'extrude', sketch: 0, height: 16 });
  });
  add('sketch:closed-spline', '2D Sketch', () => {
    const fit = [[0, 0], [22, -4], [32, 12], [18, 26], [-4, 16]];
    const { points, bulges } = splineOutline(fit, true);
    const segs = outlineSegments(points, bulges);
    let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'loop', segments: segs, outline: { points, bulges, spline: { fit, closed: true } }, plane: XY_PLANE });
    return withNode(d, { kind: 'extrude', sketch: 0, height: 16 });
  });
  add('sketch:ellipse', '2D Sketch', () => {
    const def = { center: [0, 0], rx: 16, ry: 10, angle: 0 };
    const { points, bulges } = ellipseOutline(def);
    const segs = outlineSegments(points, bulges);
    let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'loop', segments: segs, outline: { points, bulges, ellipse: def }, plane: XY_PLANE });
    return withNode(d, { kind: 'extrude', sketch: 0, height: 16 });
  });
  add('sketch:open-bezier-thin', '2D Sketch', () => {
    let d = withNode(emptyDoc(), {
      kind: 'sketch',
      profile: 'curve',
      closed: false,
      curves: [{ degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[0, 0, 0], [10, 14, 0], [22, -10, 0], [34, 6, 0]], weights: [1, 1, 1, 1] }],
      plane: XY_PLANE,
    });
    return withNode(d, { kind: 'thin-extrude', sketch: 0, height: 16, wallThickness: 4, side: 'center' });
  });

  // Group C — 3D Generators (3)
  add('gen:revolve', '3D Generators', () => {
    let d = withNode(emptyDoc(), {
      kind: 'sketch',
      profile: 'polygon',
      points: [[6, 0], [18, 0], [18, 8], [12, 8], [12, 20], [6, 20]],
      plane: XZ_PLANE,
    });
    return withNode(d, { kind: 'revolve', sketch: 0, axis: 'y', angle: 360 });
  });
  add('gen:sweep-curved', '3D Generators', () => {
    let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: XY_PLANE });
    return withNode(d, {
      kind: 'sweep',
      sketch: 0,
      path: [
        { kind: 'straight', length: 16 },
        { kind: 'bend', radius: 12, angle: 90, toward: 'x' },
        { kind: 'straight', length: 16 },
      ],
    });
  });
  add('gen:loft-2sec', '3D Generators', () => {
    let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-14, -12], max: [14, 12], plane: XY_PLANE });
    d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [-8, -6], max: [8, 6], plane: XY_PLANE });
    return withNode(d, { kind: 'loft', sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 22 }] });
  });

  // Group D — Realistic Booleans & Extrude Cuts (14)
  add('bool:box+box-offset', 'Booleans & Cuts', () => {
    let d = makeBox(emptyDoc(), 30, 24, 18, 0, 0, 0);
    const b0 = lastBodyRef(d);
    d = makeBox(d, 24, 18, 18, 14, 8, 6);
    const b1 = lastBodyRef(d);
    return withNode(d, { kind: 'union', left: b0, right: b1 });
  });
  add('bool:box+box-flush', 'Booleans & Cuts', () => {
    let d = makeBox(emptyDoc(), 40, 24, 12, 0, 0, 0);
    const b0 = lastBodyRef(d);
    d = makeBox(d, 16, 24, 24, 0, 0, 0); // flush coplanar on X=0, Y=0, Y=24, Z=0!
    const b1 = lastBodyRef(d);
    return withNode(d, { kind: 'union', left: b0, right: b1 });
  });
  add('bool:box-box-blind', 'Booleans & Cuts', () => {
    let d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const b0 = lastBodyRef(d);
    d = makeBox(d, 18, 14, 12, 11, 8, 10);
    const b1 = lastBodyRef(d);
    return withNode(d, { kind: 'difference', parent: b0, tool: b1 });
  });
  add('bool:box-box-thru-slot', 'Booleans & Cuts', () => {
    let d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const b0 = lastBodyRef(d);
    d = makeBox(d, 12, 22, 30, 14, -4, -5); // breaches front Y=0, top Z=20, bottom Z=0
    const b1 = lastBodyRef(d);
    return withNode(d, { kind: 'difference', parent: b0, tool: b1 });
  });
  add('bool:box-box-corner-notch', 'Booleans & Cuts', () => {
    let d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const b0 = lastBodyRef(d);
    d = makeBox(d, 18, 16, 12, 24, -2, 10); // L-step corner notch
    const b1 = lastBodyRef(d);
    return withNode(d, { kind: 'difference', parent: b0, tool: b1 });
  });
  add('bool:box-cyl-center', 'Booleans & Cuts', () => {
    let d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const b0 = lastBodyRef(d);
    d = makeCyl(d, 6, 30, 20, 15, -5);
    const b1 = lastBodyRef(d);
    return withNode(d, { kind: 'difference', parent: b0, tool: b1 });
  });
  add('bool:box-cyl-side-breach', 'Booleans & Cuts', () => {
    let d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const b0 = lastBodyRef(d);
    d = makeCyl(d, 8, 30, 20, 3, -5); // breaches Y=0 front face cleanly
    const b1 = lastBodyRef(d);
    return withNode(d, { kind: 'difference', parent: b0, tool: b1 });
  });
  add('bool:box-cyl-angled', 'Booleans & Cuts', () => {
    let d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const b0 = lastBodyRef(d);
    d = makeCyl(d, 5, 44, 20, 15, -12);
    const c1 = lastBodyRef(d);
    d = withNode(d, { kind: 'rotate', parent: c1, axis: 'y', angle: 30, pivot: [20, 15, 10] });
    const cRot = lastBodyRef(d);
    return withNode(d, { kind: 'difference', parent: b0, tool: cRot });
  });
  add('bool:cyl+cyl-tee', 'Booleans & Cuts', () => {
    let d = makeCyl(emptyDoc(), 10, 36, 0, 0, 0);
    const c0 = lastBodyRef(d);
    d = makeCyl(d, 7, 30, 0, 0, 0);
    const c1 = lastBodyRef(d);
    d = withNode(d, { kind: 'rotate', parent: c1, axis: 'y', angle: 90, pivot: [0, 0, 0] });
    const cRot = lastBodyRef(d);
    d = withNode(d, { kind: 'translate', parent: cRot, offset: [0, 0, 18] });
    const cMove = lastBodyRef(d);
    return withNode(d, { kind: 'union', left: c0, right: cMove });
  });
  add('cut:extrude-rect-blind', 'Booleans & Cuts', () => {
    let d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const b0 = lastBodyRef(d);
    d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [10, 8], max: [30, 22], plane: TOP20_PLANE, on: b0 });
    return runCmd(d, 'extrude', { ...EMPTY_SEL, sketches: [d.nodes.length - 1] }, { height: 8, operation: 'cut' });
  });
  add('cut:extrude-circle-thru', 'Booleans & Cuts', () => {
    let d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const b0 = lastBodyRef(d);
    d = withNode(d, { kind: 'sketch', profile: 'circle', center: [20, 15], radius: 6, plane: TOP20_PLANE, on: b0 });
    return runCmd(d, 'extrude', { ...EMPTY_SEL, sketches: [d.nodes.length - 1] }, { height: 20, operation: 'cut' });
  });
  add('cut:extrude-slot-blind', 'Booleans & Cuts', () => {
    let d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const b0 = lastBodyRef(d);
    const segs = slotSegments([12, 15], [28, 15], 4);
    d = withNode(d, { kind: 'sketch', profile: 'loop', segments: segs, slot: { a: [12, 15], b: [28, 15], r: 4 }, plane: TOP20_PLANE, on: b0 });
    return runCmd(d, 'extrude', { ...EMPTY_SEL, sketches: [d.nodes.length - 1] }, { height: 8, operation: 'cut' });
  });
  add('cut:extrude-spline-blind', 'Booleans & Cuts', () => {
    let d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const b0 = lastBodyRef(d);
    const fit = [[12, 10], [24, 8], [28, 16], [20, 22], [10, 18]];
    const { points, bulges } = splineOutline(fit, true);
    const segs = outlineSegments(points, bulges);
    d = withNode(d, { kind: 'sketch', profile: 'loop', segments: segs, outline: { points, bulges, spline: { fit, closed: true } }, plane: TOP20_PLANE, on: b0 });
    return runCmd(d, 'extrude', { ...EMPTY_SEL, sketches: [d.nodes.length - 1] }, { height: 8, operation: 'cut' });
  });
  add('bool:box+dome', 'Booleans & Cuts', () => {
    const d = makeBox(emptyDoc(), 40, 30, 16, 0, 0, 0);
    const ev = evaluateDoc(d, 0);
    const top = findTopFace(ev.bodies[0]);
    return runCmd(d, 'face-dome', { ...EMPTY_SEL, faces: [{ body: 0, face: top }] }, { height: 5 });
  });

  // Group E — Post-Modify Chains (6)
  add('post:box+fillet', 'Post-Modify', () => {
    const d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const ev = evaluateDoc(d, 0);
    const e = findTopStraightEdge(ev.bodies[0]);
    return runCmd(d, 'fillet', { ...EMPTY_SEL, edges: [{ body: 0, edge: e }] }, { radius: 3 });
  });
  add('post:box+chamfer', 'Post-Modify', () => {
    const d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const ev = evaluateDoc(d, 0);
    const e = findTopStraightEdge(ev.bodies[0]);
    return runCmd(d, 'chamfer', { ...EMPTY_SEL, edges: [{ body: 0, edge: e }] }, { distance: 3 });
  });
  add('post:box+shell', 'Post-Modify', () => {
    const d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const ev = evaluateDoc(d, 0);
    const top = findTopFace(ev.bodies[0]);
    return runCmd(d, 'shell', { ...EMPTY_SEL, faces: [{ body: 0, face: top }] }, { thickness: 2.5 });
  });
  add('post:box+draft', 'Post-Modify', () => {
    const d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const ev = evaluateDoc(d, 0);
    const side = findSideFace(ev.bodies[0]);
    return runCmd(d, 'draft', { ...EMPTY_SEL, faces: [{ body: 0, face: side }] }, { angle: 5 });
  });
  add('post:box+hole', 'Post-Modify', () => {
    const d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const ev = evaluateDoc(d, 0);
    const top = findTopFace(ev.bodies[0]);
    return runCmd(d, 'hole', { ...EMPTY_SEL, faces: [{ body: 0, face: top }] }, { diameter: 10 });
  });
  add('post:box+fillet+cut', 'Post-Modify', () => {
    let d = makeBox(emptyDoc(), 40, 30, 20, 0, 0, 0);
    const ev = evaluateDoc(d, 0);
    const e = findTopStraightEdge(ev.bodies[0]);
    d = runCmd(d, 'fillet', { ...EMPTY_SEL, edges: [{ body: 0, edge: e }] }, { radius: 3 });
    const bFil = lastBodyRef(d);
    d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [12, 8], max: [28, 22], plane: TOP20_PLANE, on: bFil });
    return runCmd(d, 'extrude', { ...EMPTY_SEL, sketches: [d.nodes.length - 1] }, { height: 8, operation: 'cut' });
  });

  return rows;
}

function normalizeError(msg) {
  return String(msg || 'unknown error')
    .replace(/\b-?\d+(\.\d+)?\b/g, 'N')
    .replace(/\bn\d+(\.[A-Za-z0-9_#|[\]-]+)+/g, '<ENTITY>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

function testOp(doc, bodies, opId, sel, overrides) {
  const cmd = commandById(opId);
  if (!cmd) return { status: 'BUILD_CRASH', reason: `missing command ${opId}` };
  const ctx = { doc, bodies, selection: sel };
  let avail;
  try {
    avail = cmd.available(ctx);
  } catch (e) {
    return { status: 'BUILD_CRASH', reason: `available() threw: ${e?.message || e}` };
  }
  if (!avail.ok) {
    return { status: 'VALID_REFUSAL', reason: avail.reason };
  }
  let nextDoc;
  try {
    const vals = { ...(cmd.defaults ? cmd.defaults(ctx) : {}), ...overrides };
    nextDoc = cmd.build(ctx, vals);
  } catch (e) {
    return { status: 'FALSE_POSITIVE', stage: 'build', reason: e?.message || String(e), code: e?.code || 'ERR' };
  }
  let ev;
  try {
    ev = evaluateDoc(nextDoc, 0);
  } catch (e) {
    return { status: 'FALSE_POSITIVE', stage: 'eval-throw', reason: e?.message || String(e), code: e?.code || 'ERR' };
  }
  if (!ev.ok) {
    return {
      status: 'FALSE_POSITIVE',
      stage: 'eval',
      reason: ev.error?.message || ev.error?.detail || JSON.stringify(ev.error),
      code: ev.error?.code || 'EVAL_ERR',
    };
  }
  try {
    const snap = partSnapshot(nextDoc);
    const out = snap.outputs[snap.outputs.length - 1];
    if (out?.brep) {
      const rep = checkBrep(out.brep, { strict: true });
      if (!rep.valid) {
        return { status: 'INVALID_BREP', reason: rep.issues.slice(0, 3).join('; '), code: 'INVALID_BREP' };
      }
    }
  } catch (e) {
    return { status: 'INVALID_BREP', reason: `snapshot/checkBrep threw: ${e?.message || e}`, code: 'SNAP_ERR' };
  }
  return { status: 'PASS' };
}

function selectFaceIndices(faces, maxN) {
  if (faces.length <= maxN) return Array.from({ length: faces.length }, (_, i) => i);
  const picked = [];
  const seen = new Set();
  const sig = (f) => {
    const nz = f.normal ? (f.normal[2] > 0.8 ? '+z' : f.normal[2] < -0.8 ? '-z' : Math.abs(f.normal[2]) < 0.2 ? 'side' : 'slope') : 'curved';
    const prefix = (f.name || '').replace(/#\d+$/, '').replace(/\d+$/, '');
    return `${f.kind || '?'}|${nz}|${prefix}`;
  };
  for (let i = 0; i < faces.length; i++) {
    const k = sig(faces[i]);
    if (!seen.has(k)) { seen.add(k); picked.push(i); }
  }
  for (let i = 0; i < faces.length && picked.length < maxN; i++) {
    if (!picked.includes(i)) picked.push(i);
  }
  return picked.slice(0, maxN);
}

function selectEdgeIndices(edges, maxN) {
  if (edges.length <= maxN) return Array.from({ length: edges.length }, (_, i) => i);
  const picked = [];
  const seen = new Set();
  const sig = (e) => {
    const curved = e.straight ? 'line' : 'curved';
    let orient = e.axis || 'other';
    if (e.a && e.b && !e.axis) {
      const dz = Math.abs(e.a[2] - e.b[2]);
      const dxy = Math.hypot(e.a[0] - e.b[0], e.a[1] - e.b[1]);
      orient = dz < 1e-3 ? 'horiz' : dxy < 1e-3 ? 'vert' : 'oblique';
    }
    const base = (e.names?.[0] || '').replace(/#\d+/g, '').replace(/\d+/g, 'N');
    return `${curved}|${orient}|${base}`;
  };
  for (let i = 0; i < edges.length; i++) {
    const k = sig(edges[i]);
    if (!seen.has(k)) { seen.add(k); picked.push(i); }
  }
  for (let i = 0; i < edges.length && picked.length < maxN; i++) {
    if (!picked.includes(i)) picked.push(i);
  }
  return picked.slice(0, maxN);
}

function runSingleRow(row) {
  const rowT0 = Date.now();
  const failures = [];
  const slowOps = [];
  let doc;
  try {
    doc = row.buildFn();
  } catch (e) {
    return {
      rowSummary: { id: row.id, group: row.group, baseErr: e?.message || String(e), ms: Date.now() - rowT0 },
      failures: [{ row: row.id, op: 'BASE_BUILD', target: '-', status: 'BASE_FAIL', reason: e?.message || String(e) }],
      slowOps,
    };
  }
  const ev = evaluateDoc(doc, 0);
  if (!ev.ok || !ev.bodies.length) {
    const reason = ev.ok ? 'no bodies' : (ev.error?.message || JSON.stringify(ev.error));
    return {
      rowSummary: { id: row.id, group: row.group, baseErr: reason, ms: Date.now() - rowT0 },
      failures: [{ row: row.id, op: 'BASE_EVAL', target: '-', status: 'BASE_FAIL', reason }],
      slowOps,
    };
  }
  const body = ev.bodies[0];
  const nFaces = body.mesh.faces.length;
  const nEdges = body.mesh.edges.length;
  const faceIdxs = selectFaceIndices(body.mesh.faces, 12);
  const edgeIdxs = selectEdgeIndices(body.mesh.edges, 14);

  const stats = {};
  const bump = (col, fn, targetDesc) => {
    process.stderr.write(`TRACE ${col} ${targetDesc}\n`);
    const opT0 = Date.now();
    const res = fn();
    const ms = Date.now() - opT0;
    if (ms > 1500) slowOps.push({ row: row.id, op: col, target: targetDesc, ms, status: res.status });
    if (!stats[col]) stats[col] = { pass: 0, validRefusal: 0, fp: 0, invalidBrep: 0, crash: 0 };
    if (res.status === 'PASS') stats[col].pass++;
    else if (res.status === 'VALID_REFUSAL') stats[col].validRefusal++;
    else if (res.status === 'FALSE_POSITIVE') {
      stats[col].fp++;
      failures.push({ row: row.id, op: col, target: targetDesc, ...res });
    } else if (res.status === 'INVALID_BREP') {
      stats[col].invalidBrep++;
      failures.push({ row: row.id, op: col, target: targetDesc, ...res });
    } else {
      stats[col].crash++;
      failures.push({ row: row.id, op: col, target: targetDesc, ...res });
    }
  };

  for (const ei of edgeIdxs) {
    const eName = body.mesh.edges[ei]?.names?.[0] || `e${ei}`;
    bump('fillet_edge', () => testOp(doc, ev.bodies, 'fillet', { ...EMPTY_SEL, edges: [{ body: 0, edge: ei }] }, { radius: 1.5 }), eName);
  }
  const topF = findTopFace(body);
  if (topF >= 0) {
    bump('fillet_loop', () => testOp(doc, ev.bodies, 'fillet', { ...EMPTY_SEL, faces: [{ body: 0, face: topF }] }, { radius: 1.5 }), body.mesh.faces[topF]?.name || `f${topF}`);
  }
  for (const ei of edgeIdxs) {
    const eName = body.mesh.edges[ei]?.names?.[0] || `e${ei}`;
    bump('chamfer_edge', () => testOp(doc, ev.bodies, 'chamfer', { ...EMPTY_SEL, edges: [{ body: 0, edge: ei }] }, { distance: 1.5 }), eName);
  }
  for (const fi of faceIdxs) {
    const f = body.mesh.faces[fi];
    const fName = `${f?.name || `f${fi}`}(${f?.kind || '?'})`;
    const fSel = { ...EMPTY_SEL, faces: [{ body: 0, face: fi }] };
    bump('extrude_join', () => testOp(doc, ev.bodies, 'extrude', fSel, { height: 5, operation: 'join' }), fName);
    bump('extrude_cut', () => testOp(doc, ev.bodies, 'extrude', fSel, { height: 2, operation: 'cut' }), fName);
    bump('offset_pos', () => testOp(doc, ev.bodies, 'offset-face', fSel, { distance: 2 }), fName);
    bump('offset_neg', () => testOp(doc, ev.bodies, 'offset-face', fSel, { distance: -1 }), fName);
    bump('draft', () => testOp(doc, ev.bodies, 'draft', fSel, { angle: 5 }), fName);
    bump('hole', () => testOp(doc, ev.bodies, 'hole', fSel, { diameter: 6, through: 'blind', depth: 8 }), fName);
  }
  const b = body.mesh.bounds;
  if (b) {
    const cx = 0.5 * (b.min[0] + b.max[0]);
    const cy = 0.5 * (b.min[1] + b.max[1]);
    const cz = b.min[2] - 5;
    const h = (b.max[2] - b.min[2]) + 10;
    const withTool = makeCyl(doc, 3.5, h, cx, cy, cz);
    const ev2 = evaluateDoc(withTool, 0);
    if (ev2.ok && ev2.bodies.length >= 2) {
      bump('bool_sub', () => testOp(withTool, ev2.bodies, 'difference', { ...EMPTY_SEL, bodies: [0, 1] }, {}), 'cyl-cross');
    } else {
      bump('bool_sub', () => ({ status: 'FALSE_POSITIVE', stage: 'tool-setup', reason: 'failed to build crossing cyl tool' }), 'cyl-cross');
    }
  }
  for (const fi of faceIdxs) {
    const f = body.mesh.faces[fi];
    const fName = `${f?.name || `f${fi}`}(${f?.kind || '?'})`;
    const fSel = { ...EMPTY_SEL, faces: [{ body: 0, face: fi }] };
    bump('shell', () => testOp(doc, ev.bodies, 'shell', fSel, { thickness: 1.5 }), fName);
  }
  return {
    rowSummary: { id: row.id, group: row.group, nFaces, nEdges, testedFaces: faceIdxs.length, testedEdges: edgeIdxs.length, ms: Date.now() - rowT0, stats },
    failures,
    slowOps,
  };
}

const rows = buildRows();
const rowArgIdx = process.argv.indexOf('--row');

if (rowArgIdx >= 0 && process.argv[rowArgIdx + 1]) {
  const targetId = process.argv[rowArgIdx + 1];
  const row = rows.find(r => r.id === targetId);
  if (!row) {
    console.error(`Unknown row ${targetId}`);
    process.exit(2);
  }
  const res = runSingleRow(row);
  process.stdout.write(JSON.stringify(res));
  process.exit(0);
}

// Parallel orchestrator with 35s per-row timeout
const selfPath = fileURLToPath(import.meta.url);
const CONCURRENCY = 6;
const ROW_TIMEOUT_MS = 35000;
const t0 = Date.now();

function spawnRow(row) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(process.execPath, [selfPath, '--row', row.id], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let lastTrace = 'BASE_BUILD';
    let timedOut = false;
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => {
      const lines = d.toString().split('\n');
      for (const line of lines) {
        if (line.startsWith('TRACE ')) lastTrace = line.slice(6).trim();
      }
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, ROW_TIMEOUT_MS);
    child.on('close', (code) => {
      clearTimeout(timer);
      const ms = Date.now() - start;
      if (timedOut) {
        process.stderr.write(`HANG ${row.id} after ${ms}ms at [${lastTrace}]\n`);
        resolve({
          rowSummary: { id: row.id, group: row.group, hangAt: lastTrace, ms },
          failures: [{ row: row.id, op: lastTrace.split(' ')[0] || 'HANG', target: lastTrace.split(' ').slice(1).join(' ') || '-', status: 'P0_HANG', reason: `Timed out >${ROW_TIMEOUT_MS}ms during ${lastTrace}` }],
          slowOps: [{ row: row.id, op: lastTrace.split(' ')[0] || 'HANG', target: lastTrace.split(' ').slice(1).join(' ') || '-', ms, status: 'P0_HANG' }],
        });
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        process.stderr.write(`done ${row.id} (${parsed.rowSummary.nFaces ?? '?'}F/${parsed.rowSummary.nEdges ?? '?'}E) in ${ms}ms\n`);
        resolve(parsed);
      } catch (e) {
        process.stderr.write(`CRASH ${row.id} exit=${code} at [${lastTrace}]\n`);
        resolve({
          rowSummary: { id: row.id, group: row.group, baseErr: `worker exit=${code} at ${lastTrace}`, ms },
          failures: [{ row: row.id, op: lastTrace.split(' ')[0] || 'CRASH', target: lastTrace.split(' ').slice(1).join(' ') || '-', status: 'BUILD_CRASH', reason: `worker exit=${code} at ${lastTrace}` }],
          slowOps: [],
        });
      }
    });
  });
}

const results = new Array(rows.length);
let nextIdx = 0;
async function worker() {
  while (nextIdx < rows.length) {
    const i = nextIdx++;
    results[i] = await spawnRow(rows[i]);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

const summary = results.map(r => r.rowSummary);
const allFailures = results.flatMap(r => r.failures);
const slowOps = results.flatMap(r => r.slowOps);

const buckets = new Map();
for (const f of allFailures) {
  const key = `${f.op} :: ${f.status} :: ${normalizeError(f.reason)}`;
  const entry = buckets.get(key) || { op: f.op, status: f.status, pattern: normalizeError(f.reason), count: 0, examples: [] };
  entry.count++;
  if (entry.examples.length < 5) entry.examples.push(`${f.row}[${f.target}] -> ${f.reason}`);
  buckets.set(key, entry);
}

const sortedBuckets = [...buckets.values()].sort((a, b) => b.count - a.count);

const totals = { cells: 0, pass: 0, validRefusal: 0, fp: 0, invalidBrep: 0, crash: 0, hang: 0 };
const colTotals = {};
for (const r of summary) {
  if (r.hangAt) totals.hang++;
  if (!r.stats) continue;
  for (const [col, s] of Object.entries(r.stats)) {
    if (!colTotals[col]) colTotals[col] = { pass: 0, validRefusal: 0, fp: 0, invalidBrep: 0, crash: 0 };
    for (const k of ['pass', 'validRefusal', 'fp', 'invalidBrep', 'crash']) {
      colTotals[col][k] += s[k];
      totals[k] += s[k];
      totals.cells += s[k];
    }
  }
}

console.log(JSON.stringify({
  elapsedMs: Date.now() - t0,
  rowCount: rows.length,
  totals,
  colTotals,
  baseFailures: summary.filter(r => r.baseErr),
  hangs: summary.filter(r => r.hangAt),
  slowOps: slowOps.sort((a, b) => b.ms - a.ms).slice(0, 25),
  topBuckets: sortedBuckets,
  rows: summary,
}, null, 2));

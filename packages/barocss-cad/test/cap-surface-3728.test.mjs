import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  analyticPlane,
  brepMassProperties,
  buildBrep,
  capSurfaceSheet,
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
} from '../dist/index.js';

function evalOut(features, id) {
  const res = evaluateCadPart({ ...emptyCadPart(), features });
  const out = res.outputs.find(o => o.id === id);
  assert.ok(out, `expected output "${id}", got [${res.outputs.map(o => o.id).join(', ')}]`);
  return out;
}

/** Merge two disjoint sheet B-Reps into a single multi-shell sheet B-Rep (prefixing IDs to avoid collision). */
function mergeDisjointSheets(sheetA, sheetB, id = 'merged_sheet') {
  const vertices = [];
  const edges = [];
  const shells = [];
  const addSheet = (b, prefix) => {
    const loopById = new Map(b.loops.map(l => [l.id, l]));
    const coedgeById = new Map(b.coedges.map(c => [c.id, c]));
    for (const v of b.vertices) {
      vertices.push({ id: `${prefix}_${v.id}`, point: [...v.point], tolerance: v.tolerance });
    }
    for (const e of b.edges) {
      edges.push({
        id: `${prefix}_${e.id}`,
        curve: e.curve,
        vertices: [`${prefix}_${e.vertices[0]}`, `${prefix}_${e.vertices[1]}`],
        tolerance: e.tolerance,
      });
    }
    for (const sh of b.shells) {
      const shFaces = sh.faces.map(fid => {
        const f = b.faces.find(x => x.id === fid);
        return {
          id: `${prefix}_${f.id}`,
          ...(f.name ? { name: `${prefix}.${f.name}` } : {}),
          ...(f.color ? { color: f.color } : {}),
          ...(f.analytic ? { analytic: f.analytic } : {}),
          surface: f.surface,
          sense: f.sense,
          loops: f.loops.map(lid => {
            const lp = loopById.get(lid);
            return {
              kind: lp.kind,
              uses: lp.coedges.map(cid => {
                const ce = coedgeById.get(cid);
                return { edge: `${prefix}_${ce.edge}`, sense: ce.sense };
              }),
            };
          }),
        };
      });
      shells.push({ id: `${prefix}_${sh.id}`, closed: sh.closed, faces: shFaces });
    }
  };
  addSheet(sheetA, 'a');
  addSheet(sheetB, 'b');
  const merged = buildBrep({
    source: { family: 'test', id },
    vertices,
    edges,
    bodies: [{ id: `${id}_body`, kind: 'sheet', shells }],
    tolerance: 1e-4,
  });
  assert.equal(checkBrep(merged, { strict: true }).valid, true);
  return merged;
}

/** Build a bilinear planar NURBS surface from 4 corners p00, p10, p11, p01. */
function makeQuadSurface(id, p00, p10, p11, p01) {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [p00, p01],
      [p10, p11],
    ],
    weights: [[1, 1], [1, 1]],
  };
}

function makeLineCurve(id, a, b) {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [a, b],
    weights: [1, 1],
  };
}

/**
 * Build a subdivided box [0,40]x[0,40]x[0,10] whose top face (Z=10) is a 4x4 grid of quads
 * with two diagonally touching interior cells [10,20]x[10,20] and [20,30]x[20,30] removed,
 * creating two coplanar openings sharing a single figure-8 vertex (20,20,10).
 */
function buildCoplanarFigure8BoxSheet() {
  const verts = [];
  const vertIndex = new Map();
  const addV = (p) => {
    const key = `${p[0]},${p[1]},${p[2]}`;
    const have = vertIndex.get(key);
    if (have) return have;
    const vid = `v${verts.length}`;
    vertIndex.set(key, vid);
    verts.push({ id: vid, point: p, tolerance: 1e-4 });
    return vid;
  };
  const edges = [];
  const edgeIndex = new Map();
  const useEdge = (aPt, bPt) => {
    const va = addV(aPt);
    const vb = addV(bPt);
    const fwdKey = `${va}->${vb}`;
    const revKey = `${vb}->${va}`;
    if (edgeIndex.has(fwdKey)) return { edge: edgeIndex.get(fwdKey), sense: 'forward' };
    if (edgeIndex.has(revKey)) return { edge: edgeIndex.get(revKey), sense: 'reversed' };
    const eid = `e${edges.length}`;
    edgeIndex.set(fwdKey, eid);
    edges.push({ id: eid, curve: makeLineCurve(eid, aPt, bPt), vertices: [va, vb], tolerance: 1e-4 });
    return { edge: eid, sense: 'forward' };
  };
  const faces = [];
  const addQuad = (fid, p0, p1, p2, p3, normal) => {
    faces.push({
      id: fid,
      surface: makeQuadSurface(fid, p0, p1, p2, p3),
      analytic: analyticPlane(p0, normal),
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [useEdge(p0, p1), useEdge(p1, p2), useEdge(p2, p3), useEdge(p3, p0)],
      }],
    });
  };

  // Top face Z=10: 4x4 grid of 10mm quads, omitting (1,1) and (2,2) which touch at (20,20,10).
  for (let ix = 0; ix < 4; ix++) {
    for (let iy = 0; iy < 4; iy++) {
      if ((ix === 1 && iy === 1) || (ix === 2 && iy === 2)) continue;
      const x0 = ix * 10, x1 = (ix + 1) * 10;
      const y0 = iy * 10, y1 = (iy + 1) * 10;
      addQuad(`top_${ix}_${iy}`, [x0, y0, 10], [x1, y0, 10], [x1, y1, 10], [x0, y1, 10], [0, 0, 1]);
    }
  }
  // Bottom face Z=0 (4x4 grid so side walls share exact 10mm segments cleanly)
  for (let ix = 0; ix < 4; ix++) {
    for (let iy = 0; iy < 4; iy++) {
      const x0 = ix * 10, x1 = (ix + 1) * 10;
      const y0 = iy * 10, y1 = (iy + 1) * 10;
      addQuad(`bot_${ix}_${iy}`, [x0, y0, 0], [x0, y1, 0], [x1, y1, 0], [x1, y0, 0], [0, 0, -1]);
    }
  }
  // 4 side walls (4 segments each)
  for (let i = 0; i < 4; i++) {
    const a = i * 10, b = (i + 1) * 10;
    addQuad(`sy0_${i}`, [a, 0, 0], [b, 0, 0], [b, 0, 10], [a, 0, 10], [0, -1, 0]);
    addQuad(`sy1_${i}`, [b, 40, 0], [a, 40, 0], [a, 40, 10], [b, 40, 10], [0, 1, 0]);
    addQuad(`sx0_${i}`, [0, b, 0], [0, a, 0], [0, a, 10], [0, b, 10], [-1, 0, 0]);
    addQuad(`sx1_${i}`, [40, a, 0], [40, b, 0], [40, b, 10], [40, a, 10], [1, 0, 0]);
  }

  const brep = buildBrep({
    source: { family: 'test', id: 'fig8_coplanar_box' },
    vertices: verts,
    edges,
    bodies: [{ id: 'fig8_sheet', kind: 'sheet', shells: [{ id: 'sh0', closed: false, faces }] }],
    tolerance: 1e-4,
  });
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  return brep;
}

/**
 * Build a subdivided box [0,40]x[0,20]x[0,20] with TWO orthogonal-plane openings sharing a
 * single figure-8 vertex (20,20,0) on the bottom/back crease:
 *   Opening 1 on Z=0: [10,20] x [10,20] (bottom face)
 *   Opening 2 on Y=20: [20,30] x [0,10] (back face)
 * Every other face of the box is present, so the ONLY naked edges are the two orthogonal 4-edge
 * squares meeting at vertex (20,20,0).
 */
function buildOrthogonalFigure8BoxSheet() {
  const verts = [];
  const vertIndex = new Map();
  const addV = (p) => {
    const key = `${p[0]},${p[1]},${p[2]}`;
    const have = vertIndex.get(key);
    if (have) return have;
    const vid = `v${verts.length}`;
    vertIndex.set(key, vid);
    verts.push({ id: vid, point: p, tolerance: 1e-4 });
    return vid;
  };
  const edges = [];
  const edgeIndex = new Map();
  const useEdge = (aPt, bPt) => {
    const va = addV(aPt);
    const vb = addV(bPt);
    const fwdKey = `${va}->${vb}`;
    const revKey = `${vb}->${va}`;
    if (edgeIndex.has(fwdKey)) return { edge: edgeIndex.get(fwdKey), sense: 'forward' };
    if (edgeIndex.has(revKey)) return { edge: edgeIndex.get(revKey), sense: 'reversed' };
    const eid = `e${edges.length}`;
    edgeIndex.set(fwdKey, eid);
    edges.push({ id: eid, curve: makeLineCurve(eid, aPt, bPt), vertices: [va, vb], tolerance: 1e-4 });
    return { edge: eid, sense: 'forward' };
  };
  const faces = [];
  const addQuad = (fid, p0, p1, p2, p3, normal) => {
    faces.push({
      id: fid,
      surface: makeQuadSurface(fid, p0, p1, p2, p3),
      analytic: analyticPlane(p0, normal),
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [useEdge(p0, p1), useEdge(p1, p2), useEdge(p2, p3), useEdge(p3, p0)],
      }],
    });
  };

  // Bottom Z=0 (4x2 grid), omit (ix=1, iy=1) -> [10,20]x[10,20] touching (20,20,0)
  for (let ix = 0; ix < 4; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      if (ix === 1 && iy === 1) continue;
      const x0 = ix * 10, x1 = (ix + 1) * 10;
      const y0 = iy * 10, y1 = (iy + 1) * 10;
      addQuad(`bot_${ix}_${iy}`, [x0, y0, 0], [x0, y1, 0], [x1, y1, 0], [x1, y0, 0], [0, 0, -1]);
    }
  }
  // Top Z=20 (4x2 grid)
  for (let ix = 0; ix < 4; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      const x0 = ix * 10, x1 = (ix + 1) * 10;
      const y0 = iy * 10, y1 = (iy + 1) * 10;
      addQuad(`top_${ix}_${iy}`, [x0, y0, 20], [x1, y0, 20], [x1, y1, 20], [x0, y1, 20], [0, 0, 1]);
    }
  }
  // Back Y=20 (4x2 grid in X,Z), omit (ix=2, iz=0) -> [20,30]x[0,10] touching (20,20,0)
  for (let ix = 0; ix < 4; ix++) {
    for (let iz = 0; iz < 2; iz++) {
      if (ix === 2 && iz === 0) continue;
      const x0 = ix * 10, x1 = (ix + 1) * 10;
      const z0 = iz * 10, z1 = (iz + 1) * 10;
      addQuad(`back_${ix}_${iz}`, [x1, 20, z0], [x0, 20, z0], [x0, 20, z1], [x1, 20, z1], [0, 1, 0]);
    }
  }
  // Front Y=0 (4x2 grid in X,Z)
  for (let ix = 0; ix < 4; ix++) {
    for (let iz = 0; iz < 2; iz++) {
      const x0 = ix * 10, x1 = (ix + 1) * 10;
      const z0 = iz * 10, z1 = (iz + 1) * 10;
      addQuad(`front_${ix}_${iz}`, [x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1], [0, -1, 0]);
    }
  }
  // Left X=0 & Right X=40 (2x2 grid in Y,Z)
  for (let iy = 0; iy < 2; iy++) {
    for (let iz = 0; iz < 2; iz++) {
      const y0 = iy * 10, y1 = (iy + 1) * 10;
      const z0 = iz * 10, z1 = (iz + 1) * 10;
      addQuad(`left_${iy}_${iz}`, [0, y1, z0], [0, y0, z0], [0, y0, z1], [0, y1, z1], [-1, 0, 0]);
      addQuad(`right_${iy}_${iz}`, [40, y0, z0], [40, y1, z0], [40, y1, z1], [40, y0, z1], [1, 0, 0]);
    }
  }

  const brep = buildBrep({
    source: { family: 'test', id: 'fig8_ortho_box' },
    vertices: verts,
    edges,
    bodies: [{ id: 'fig8_ortho_sheet', kind: 'sheet', shells: [{ id: 'sh0', closed: false, faces }] }],
    tolerance: 1e-4,
  });
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  return brep;
}

describe('cap-surface annular, multi-shell, analytic, and figure-8 fixes (#3728)', () => {
  it('(1a) caps a hollow tube (R=20, r=10, H=50) from a bored cylinder into a single watertight solid with exact volume', () => {
    const outer = evalOut([
      { id: 'sk_out', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
      { id: 'cyl_out', kind: 'extrude', sketch: 'sk_out', height: 50 },
      { id: 'bore', kind: 'hole', target: 'cyl_out', face: 'cyl_out.top', center: [0, 0], radius: 10 },
    ], 'bore');

    const wallNames = outer.brep.faces
      .filter(f => f.analytic?.kind === 'cylinder')
      .map(f => f.name ?? f.id);
    assert.ok(wallNames.length >= 2, `expected outer + inner cylinder walls, got ${wallNames.length}`);

    const openTube = evalOut([
      { id: 'sk_out', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
      { id: 'cyl_out', kind: 'extrude', sketch: 'sk_out', height: 50 },
      { id: 'bore', kind: 'hole', target: 'cyl_out', face: 'cyl_out.top', center: [0, 0], radius: 10 },
      { id: 'tube_walls', kind: 'offset-surface', target: 'bore', faces: wallNames, distance: 0 },
    ], 'tube_walls');

    const res = capSurfaceSheet({ id: 'hollow_tube_cap', brep: openTube.brep, mode: 'solid' });
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `expected valid strict B-Rep, got: ${chk.issues.join('; ')}`);
    assert.equal(res.brep.bodies[0].kind, 'solid');
    assert.equal(res.brep.bodies[0].shells.length, 1);
    assert.equal(res.report.closed, true);
    assert.equal(res.report.solid, true);
    assert.equal(res.report.skippedNonPlanarLoops, 0);
    assert.equal(res.report.cappedLoops, 4);

    // Two annular planar cap faces, each having 1 outer + 1 inner loop + analyticPlane descriptor
    const caps = res.brep.faces.filter(f => (f.name ?? '').startsWith('hollow_tube_cap.cap'));
    assert.equal(caps.length, 2, 'hollow tube must produce 2 annular cap faces (not 4 overlapping disks)');
    for (const c of caps) {
      assert.equal(c.loops.length, 2, `annular cap ${c.id} must have 1 outer + 1 inner loop`);
      assert.equal(c.analytic?.kind, 'plane');
    }

    const expectedVol = Math.PI * (20 * 20 - 10 * 10) * 50;
    const vol = brepMassProperties(res.brep, 1).volume;
    assert.ok(
      Math.abs(vol - expectedVol) / expectedVol < 1e-3,
      `expected hollow tube volume ~${expectedVol.toFixed(2)} mm³, got ${vol.toFixed(2)} mm³`,
    );
  });

  it('(1b) caps two independently extruded concentric open cylinders (auto-flipping inner bore wall) into a watertight hollow tube', () => {
    const outerCyl = evalOut([
      { id: 'sk_o', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
      { id: 's_o', kind: 'surface-extrude', sketch: 'sk_o', distance: 50 },
    ], 's_o').brep;
    const innerCyl = evalOut([
      { id: 'sk_i', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
      { id: 's_i', kind: 'surface-extrude', sketch: 'sk_i', distance: 50 },
    ], 's_i').brep;

    const merged = mergeDisjointSheets(outerCyl, innerCyl, 'two_extrude_tube');
    const res = capSurfaceSheet({ id: 'two_extrude_cap', brep: merged, mode: 'solid' });
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `expected valid strict B-Rep, got: ${chk.issues.join('; ')}`);
    assert.equal(res.brep.bodies[0].kind, 'solid');
    assert.equal(res.brep.bodies[0].shells.length, 1);

    const expectedVol = Math.PI * (20 * 20 - 10 * 10) * 50;
    const vol = brepMassProperties(res.brep, 1).volume;
    assert.ok(
      Math.abs(vol - expectedVol) / expectedVol < 1e-3,
      `expected hollow tube volume ~${expectedVol.toFixed(2)} mm³, got ${vol.toFixed(2)} mm³`,
    );
  });

  it('(2) caps a through-hole box sheet with both top and bottom annular openings preserving the hole', () => {
    const base = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
      { id: 'hole', kind: 'hole', target: 'plate', face: 'plate.top', center: [30, 20], radius: 7 },
    ];
    const holeSolid = evalOut(base, 'hole').brep;
    const wallNames = holeSolid.faces
      .filter(f => f.name !== 'plate.top' && f.name !== 'plate.bottom')
      .map(f => f.name ?? f.id);
    const openSheet = evalOut([
      ...base,
      { id: 'walls', kind: 'offset-surface', target: 'hole', faces: wallNames, distance: 0 },
    ], 'walls').brep;

    const res = capSurfaceSheet({ id: 'hole_box_cap', brep: openSheet, mode: 'solid' });
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `expected valid strict B-Rep, got: ${chk.issues.join('; ')}`);
    assert.equal(res.brep.bodies[0].kind, 'solid');
    assert.equal(res.brep.bodies[0].shells.length, 1);
    assert.equal(res.brep.loops.filter(l => l.kind === 'inner').length, 2);

    const expectedVol = (60 * 40 - Math.PI * 7 * 7) * 8;
    const vol = brepMassProperties(res.brep, 1).volume;
    assert.ok(
      Math.abs(vol - expectedVol) / expectedVol < 1e-3,
      `expected bored plate volume ~${expectedVol.toFixed(2)} mm³, got ${vol.toFixed(2)} mm³`,
    );
  });

  it('(3) caps a 2-shell disjoint open cups sheet into 2 closed shells with exact combined volume', () => {
    const cupA = evalOut([
      { id: 'sk_a', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'box_a', kind: 'extrude', sketch: 'sk_a', height: 12 },
      { id: 'cup_a', kind: 'offset-surface', target: 'box_a', faces: ['box_a.bottom', 'box_a.side0', 'box_a.side1', 'box_a.side2', 'box_a.side3'], distance: 0 },
    ], 'cup_a').brep;
    const cupB = evalOut([
      { id: 'sk_b', kind: 'sketch', profile: 'rectangle', min: [40, 0], max: [55, 10] },
      { id: 'box_b', kind: 'extrude', sketch: 'sk_b', height: 8 },
      { id: 'cup_b', kind: 'offset-surface', target: 'box_b', faces: ['box_b.bottom', 'box_b.side0', 'box_b.side1', 'box_b.side2', 'box_b.side3'], distance: 0 },
    ], 'cup_b').brep;

    const merged = mergeDisjointSheets(cupA, cupB, 'two_cups');
    const res = capSurfaceSheet({ id: 'two_cups_cap', brep: merged, mode: 'solid' });
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `expected valid strict B-Rep, got: ${chk.issues.join('; ')}`);
    assert.equal(res.brep.bodies[0].kind, 'solid');
    assert.equal(res.brep.shells.length, 2);
    assert.ok(res.brep.shells.every(sh => sh.closed));
    assert.equal(res.report.cappedLoops, 2);

    const expectedVol = 10 * 10 * 12 + 15 * 10 * 8;
    const vol = brepMassProperties(res.brep, 1).volume;
    assert.ok(
      Math.abs(vol - expectedVol) / expectedVol < 1e-4,
      `expected combined cup volume ${expectedVol}, got ${vol}`,
    );
  });

  it('(4) preserves analytic & color descriptors on existing faces, flips analytic on volume flip, and attaches analyticPlane to cap faces', () => {
    const cup = evalOut([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
      { id: 'open_cup', kind: 'offset-surface', target: 'box', faces: ['box.bottom', 'box.side0', 'box.side1', 'box.side2', 'box.side3'], distance: 0 },
    ], 'open_cup').brep;

    // Color source faces AND invert all face senses so capSurfaceSheet must flip orientation & analytic descriptors.
    const loopById = new Map(cup.loops.map(l => [l.id, l]));
    const coedgeById = new Map(cup.coedges.map(c => [c.id, c]));
    const invertedCup = buildBrep({
      source: { family: 'test', id: 'inverted_colored_cup' },
      vertices: cup.vertices.map(v => ({ id: v.id, point: [...v.point], tolerance: v.tolerance })),
      edges: cup.edges.map(e => ({ id: e.id, curve: e.curve, vertices: [...e.vertices], tolerance: e.tolerance })),
      bodies: [{
        id: 'inv_sheet',
        kind: 'sheet',
        shells: [{
          id: 'inv_sh',
          closed: false,
          faces: cup.faces.map((f, idx) => ({
            id: f.id,
            name: f.name,
            color: `#11223${idx}`,
            analytic: f.analytic
              ? {
                  ...f.analytic,
                  normal: f.analytic.kind === 'plane'
                    ? [-f.analytic.normal[0], -f.analytic.normal[1], -f.analytic.normal[2]]
                    : undefined,
                }
              : undefined,
            surface: f.surface,
            sense: f.sense === 'forward' ? 'reversed' : 'forward',
            loops: f.loops.map(lid => {
              const lp = loopById.get(lid);
              return {
                kind: lp.kind,
                uses: [...lp.coedges].reverse().map(cid => {
                  const ce = coedgeById.get(cid);
                  return { edge: ce.edge, sense: ce.sense === 'forward' ? 'reversed' : 'forward' };
                }),
              };
            }),
          })),
        }],
      }],
      tolerance: 1e-4,
    });
    assert.equal(checkBrep(invertedCup, { strict: true }).valid, true);

    const res = capSurfaceSheet({ id: 'colored_cap', brep: invertedCup, mode: 'solid' });
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
    assert.ok(Math.abs(brepMassProperties(res.brep, 1).volume - 1000) < 1e-2);

    const expectedColorsByName = new Map(cup.faces.map((f, idx) => [f.name, `#11223${idx}`]));
    const srcFaces = res.brep.faces.filter(f => !(f.name ?? '').startsWith('colored_cap.cap'));
    assert.equal(srcFaces.length, 5);
    for (const sf of srcFaces) {
      assert.equal(sf.color, expectedColorsByName.get(sf.name));
      assert.equal(sf.analytic?.kind, 'plane');
    }
    const bottomFace = srcFaces.find(f => f.analytic?.kind === 'plane' && Math.abs(f.analytic.origin[2]) < 1e-6 && Math.abs(f.analytic.normal[2]) > 0.9);
    assert.ok(bottomFace, 'bottom face should retain plane analytic descriptor');
    assert.ok(bottomFace.analytic.normal[2] < -0.99, `flipped bottom face normal must point -Z, got ${bottomFace.analytic.normal}`);

    const capFace = res.brep.faces.find(f => (f.name ?? '').startsWith('colored_cap.cap'));
    assert.ok(capFace, 'cap face must exist');
    assert.equal(capFace.analytic?.kind, 'plane');
    assert.ok(capFace.analytic.normal[2] > 0.99, `top cap normal must point +Z, got ${capFace.analytic.normal}`);
  });

  it('(5) cleanly separates both coplanar and orthogonal planar openings sharing a figure-8 vertex into strict watertight solids', () => {
    // (5a) Coplanar diagonal openings on Z=10 sharing (20,20,10)
    const coplanarFig8 = buildCoplanarFigure8BoxSheet();
    const resCoplanar = capSurfaceSheet({ id: 'fig8_coplanar_cap', brep: coplanarFig8, mode: 'solid' });
    const chkA = checkBrep(resCoplanar.brep, { strict: true });
    assert.equal(chkA.valid, true, `coplanar figure-8 failed strict check: ${chkA.issues.join('; ')}`);
    assert.equal(resCoplanar.report.cappedLoops, 2);
    assert.equal(resCoplanar.report.skippedNonPlanarLoops, 0);
    assert.equal(resCoplanar.report.solid, true);
    assert.ok(Math.abs(brepMassProperties(resCoplanar.brep, 1).volume - 40 * 40 * 10) < 1e-1);

    // (5b) Orthogonal openings on Z=0 and Y=20 sharing (20,20,0)
    const orthoFig8 = buildOrthogonalFigure8BoxSheet();
    const resOrtho = capSurfaceSheet({ id: 'fig8_ortho_cap', brep: orthoFig8, mode: 'solid' });
    const chkB = checkBrep(resOrtho.brep, { strict: true });
    assert.equal(chkB.valid, true, `orthogonal figure-8 failed strict check: ${chkB.issues.join('; ')}`);
    assert.equal(resOrtho.report.cappedLoops, 2);
    assert.equal(resOrtho.report.skippedNonPlanarLoops, 0);
    assert.equal(resOrtho.report.solid, true);
    assert.ok(Math.abs(brepMassProperties(resOrtho.brep, 1).volume - 40 * 20 * 20) < 1e-1);
  });
});

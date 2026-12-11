import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepFromTriangles,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  massPropertiesOf,
  resizeCylindricalFeature,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const out = features => evaluateCadPart(doc(features)).outputs.at(-1);
const yz = Object.freeze({ origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] });
const xz = Object.freeze({ origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] });

function watertight(brep) {
  const m = tessellateBrep(brep, { segmentsPerQuarter: 16 });
  const p = m.positions, ix = m.indices, he = new Map();
  const key = i => `${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]}`;
  for (let t = 0; t < ix.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const s = `${key(ix[t + e])}>${key(ix[t + (e + 1) % 3])}`;
      he.set(s, (he.get(s) ?? 0) + 1);
    }
  }
  return [...he].every(([s, n]) => {
    const [x, y] = s.split('>');
    return he.get(`${y}>${x}`) === n;
  });
}

test('resizeCylindricalFeature: cylinder meeting oblique sloped planes (hole and boss, grow and shrink) matches exact analytical volume', () => {
  // 1. Sloped wedge block with vertical through-hole (top face tilted)
  const wedgeHole = [
    { id: 'ws', kind: 'sketch', profile: 'polygon', points: [[-20, 0], [20, 0], [20, 24], [-20, 12]], plane: xz },
    { id: 'w', kind: 'extrude', sketch: 'ws', height: 30, from: -15 },
    { id: 'hs', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4 },
    { id: 'h', kind: 'extrude', sketch: 'hs', height: 40, from: -5 },
    { id: 'u', kind: 'difference', target: 'w', tool: 'h' },
  ];
  const wh0 = out(wedgeHole).brep;
  const whFace = wh0.faces.find(f => /h\.side0/.test(f.name)).name;
  const wedgeVol = 40 * 18 * 30;
  for (const rNew of [6.5, 2.5]) {
    const res = resizeCylindricalFeature(wh0, [whFace], rNew, `wedge_r${rNew}`);
    assert.equal(res.check.valid, true, `wedge-hole r=${rNew}`);
    assert.ok(watertight(res.brep), `wedge-hole r=${rNew} watertight`);
    const expected = wedgeVol - Math.PI * rNew * rNew * 18;
    assert.ok(Math.abs(res.volumeAfterMM3 - expected) < 1e-8, `r=${rNew}: ${res.volumeAfterMM3} vs ${expected}`);
  }

  // 2. Solid cylinder cut by an oblique plane (slanted top boss)
  const oblPlane = { origin: [0, 0, 20], normal: [Math.sin(0.35), 0, Math.cos(0.35)], xAxis: [Math.cos(0.35), 0, -Math.sin(0.35)] };
  const oblCyl = [
    { id: 'as', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
    { id: 'a', kind: 'extrude', sketch: 'as', height: 40 },
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [-25, -25], max: [25, 25], plane: oblPlane },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 30 },
    { id: 'u', kind: 'difference', target: 'a', tool: 'b' },
  ];
  const oc0 = out(oblCyl).brep;
  const ocFace = oc0.faces.find(f => /a\.side0/.test(f.name)).name;
  for (const rNew of [10, 6]) {
    const res = resizeCylindricalFeature(oc0, [ocFace], rNew, `obl_r${rNew}`);
    assert.equal(res.check.valid, true, `oblique-cyl r=${rNew}`);
    assert.ok(watertight(res.brep), `oblique-cyl r=${rNew} watertight`);
    const expected = Math.PI * rNew * rNew * 20;
    assert.ok(Math.abs(res.volumeAfterMM3 - expected) < 1e-8, `r=${rNew}: ${res.volumeAfterMM3} vs ${expected}`);
  }
});

test('resizeCylindricalFeature: cylinder meeting curved adjacent faces (pipe tee branch, transverse cylinder bore, sphere boss/bore)', () => {
  // 1. Pipe tee branch (cylinder × cylinder union): grow & shrink
  const mkTee = r => [
    { id: 'as', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: yz },
    { id: 'a', kind: 'extrude', sketch: 'as', height: 60 },
    { id: 'bs', kind: 'sketch', profile: 'circle', center: [30, 0], radius: r },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 25 },
    { id: 'u', kind: 'union', target: 'a', tool: 'b' },
  ];
  const tee0 = out(mkTee(5)).brep;
  const teeFace = tee0.faces.find(f => /b\.side0/.test(f.name)).name;
  for (const rNew of [7, 3]) {
    const res = resizeCylindricalFeature(tee0, [teeFace], rNew, `tee_r${rNew}`);
    assert.equal(res.check.valid, true, `tee r=${rNew}`);
    assert.ok(watertight(res.brep), `tee r=${rNew} watertight`);
    const refVol = massPropertiesOf(out(mkTee(rNew))).volume;
    assert.ok(Math.abs(res.volumeAfterMM3 - refVol) < 1e-6, `tee r=${rNew}: ${res.volumeAfterMM3} vs ${refVol}`);
  }

  // 2. Transverse bore through cylinder (cylinder − cylinder): grow & shrink
  const mkCrossHole = r => [
    { id: 'as', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12, plane: yz },
    { id: 'a', kind: 'extrude', sketch: 'as', height: 60 },
    { id: 'bs', kind: 'sketch', profile: 'circle', center: [30, 0], radius: r },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 40, from: -20 },
    { id: 'u', kind: 'difference', target: 'a', tool: 'b' },
  ];
  const ch0 = out(mkCrossHole(5)).brep;
  const chFace = ch0.faces.find(f => /b\.side0/.test(f.name)).name;
  for (const rNew of [7, 3]) {
    const res = resizeCylindricalFeature(ch0, [chFace], rNew, `cross_r${rNew}`);
    assert.equal(res.check.valid, true, `cross-hole r=${rNew}`);
    assert.ok(watertight(res.brep), `cross-hole r=${rNew} watertight`);
    const refVol = massPropertiesOf(out(mkCrossHole(rNew))).volume;
    assert.ok(Math.abs(res.volumeAfterMM3 - refVol) < 1e-6, `cross-hole r=${rNew}: ${res.volumeAfterMM3} vs ${refVol}`);
  }

  // 3. Cylinder boss and through-hole on a sphere: grow & shrink
  const sphereSegs = [{ kind: 'arc', start: [0, -12], center: [0, 0], direction: 'ccw' }, { kind: 'line', start: [0, 12] }];
  for (const [label, op, h, from] of [['sphere-boss', 'union', 22, 0], ['sphere-hole', 'difference', 30, -15]]) {
    const mkSph = r => [
      { id: 'ss', kind: 'sketch', profile: 'loop', segments: sphereSegs },
      { id: 's', kind: 'revolve', sketch: 'ss', axis: { origin: [0, 0], direction: 'y' } },
      { id: 'cs', kind: 'sketch', profile: 'circle', center: [3, 0], radius: r },
      { id: 'c0', kind: 'extrude', sketch: 'cs', height: h, from },
      { id: 'u', kind: op, target: 's', tool: 'c0' },
    ];
    const b0 = out(mkSph(5)).brep;
    const fName = b0.faces.find(f => /c0\.side0/.test(f.name)).name;
    for (const rNew of [6, 3.5]) {
      const res = resizeCylindricalFeature(b0, [fName], rNew, `${label}_r${rNew}`);
      assert.equal(res.check.valid, true, `${label} r=${rNew}`);
      assert.ok(watertight(res.brep), `${label} r=${rNew} watertight`);
      const refVol = massPropertiesOf(out(mkSph(rNew))).volume;
      assert.ok(Math.abs(res.volumeAfterMM3 - refVol) < 1e-4, `${label} r=${rNew}: ${res.volumeAfterMM3} vs ${refVol}`);
    }
  }
});

test('trimmed-cylinder shell and holed-revolve shell: strict validity, watertightness, and exact analytical Pappus volume', () => {
  // 1. Shell of sloped wedge block with vertical through-hole (concave cylinder trimmed by oblique plane)
  const wedgeHole = [
    { id: 'ws', kind: 'sketch', profile: 'polygon', points: [[-20, 0], [20, 0], [20, 24], [-20, 12]], plane: xz },
    { id: 'w', kind: 'extrude', sketch: 'ws', height: 30, from: -15 },
    { id: 'hs', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4 },
    { id: 'h', kind: 'extrude', sketch: 'hs', height: 40, from: -5 },
    { id: 'u', kind: 'difference', target: 'w', tool: 'h' },
  ];
  const shWedge = out([...wedgeHole, { id: 'sh', kind: 'shell', target: 'u', thickness: 1.5, open: ['w.side0'] }]);
  assert.equal(checkBrep(shWedge.brep, { strict: true }).valid, true);
  assert.ok(watertight(shWedge.brep));
  const vWedgeOrig = massPropertiesOf(out(wedgeHole)).volume;
  const vWedgeShell = massPropertiesOf(shWedge).volume;
  assert.ok(vWedgeShell > 0 && vWedgeShell < 0.4 * vWedgeOrig, `shelled wedge volume ${vWedgeShell} vs orig ${vWedgeOrig}`);

  // 2. Shell of cylinder with transverse through-bore (outer cylinder with inner saddle loop + concave bore)
  const crossHole = [
    { id: 'as', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12, plane: yz },
    { id: 'a', kind: 'extrude', sketch: 'as', height: 60 },
    { id: 'bs', kind: 'sketch', profile: 'circle', center: [30, 0], radius: 5 },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 40, from: -20 },
    { id: 'u', kind: 'difference', target: 'a', tool: 'b' },
  ];
  const shCross = out([...crossHole, { id: 'sh', kind: 'shell', target: 'u', thickness: 1.5, open: ['a.top'] }]);
  assert.equal(checkBrep(shCross.brep, { strict: true }).valid, true);
  assert.ok(watertight(shCross.brep));
  const vCrossOrig = massPropertiesOf(out(crossHole)).volume;
  const vCrossShell = massPropertiesOf(shCross).volume;
  assert.ok(vCrossShell > 0 && vCrossShell < 0.4 * vCrossOrig, `shelled cross-hole volume ${vCrossShell} vs orig ${vCrossOrig}`);

  // 3. Shell of holed revolved body (hollow section has internal island around inner bore — open and closed)
  const revWithIsland = [
    {
      id: 'rs',
      kind: 'sketch',
      profile: 'rectangle',
      min: [10, 0],
      max: [34, 24],
      holes: [[{ kind: 'line', start: [20, 10] }, { kind: 'line', start: [24, 10] }, { kind: 'line', start: [24, 14] }, { kind: 'line', start: [20, 14] }]],
      plane: xz,
    },
    { id: 'r', kind: 'revolve', sketch: 'rs', axis: { origin: [0, 0], direction: 'y' } },
  ];
  const pappus = (r0, r1, h) => Math.PI * (r1 * r1 - r0 * r0) * h;
  const islandPad = pappus(20, 24, 3) + pappus(18.5, 20, 4) + pappus(24, 25.5, 4) + 2 * Math.PI * 22 * Math.PI * 1.5 * 1.5;

  const shRevOpen = out([...revWithIsland, { id: 'sh', kind: 'shell', target: 'r', thickness: 1.5, open: ['r.side0'] }]);
  const expOpen = (pappus(10, 34, 24) - pappus(11.5, 32.5, 22.5)) + islandPad;
  assert.equal(checkBrep(shRevOpen.brep, { strict: true }).valid, true);
  assert.ok(watertight(shRevOpen.brep));
  assert.ok(Math.abs(massPropertiesOf(shRevOpen).volume - expOpen) < 1e-6);
  assert.ok(Math.abs(brepMassProperties(shRevOpen.brep, 1).volume - expOpen) < 1e-6);

  const shRevClosed = out([...revWithIsland, { id: 'sh', kind: 'shell', target: 'r', thickness: 1.5, open: [] }]);
  const expClosed = (pappus(10, 34, 24) - pappus(11.5, 32.5, 21.0)) + islandPad;
  assert.equal(checkBrep(shRevClosed.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(massPropertiesOf(shRevClosed).volume - expClosed) < 1e-6);
  assert.ok(Math.abs(brepMassProperties(shRevClosed.brep, 1).volume - expClosed) < 1e-6);
});

test('far-from-origin mesh volume, centroid, and brepFromTriangles outward winding stay exact without cancellation (#29856)', () => {
  const far = [9e5, -8e5, 7e5];
  const cube = out([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [1, 1] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 1 },
  ]).brep;
  const farCube = transformBrep(cube, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: far });
  const tess = tessellateBrep(farCube, { segmentsPerQuarter: 2 });

  // Also test with intentionally inverted input winding to verify outward-orientation detection stays exact far from origin!
  const invertedIndices = new Uint32Array(tess.indices.length);
  for (let i = 0; i < tess.indices.length; i += 3) {
    invertedIndices[i] = tess.indices[i];
    invertedIndices[i + 1] = tess.indices[i + 2];
    invertedIndices[i + 2] = tess.indices[i + 1];
  }
  for (const [label, idxArr] of [['outward', tess.indices], ['inverted', invertedIndices]]) {
    const meshBrep = brepFromTriangles(tess.positions, idxArr, { id: `far_${label}` });
    assert.equal(checkBrep(meshBrep, { strict: true }).valid, true, label);
    const mp = brepMassProperties(meshBrep, 1);
    assert.ok(Math.abs(mp.volume - 1) < 1e-9, `${label}: vol=${mp.volume}`);
    const cErr = Math.hypot(mp.centroid[0] - (far[0] + 0.5), mp.centroid[1] - (far[1] + 0.5), mp.centroid[2] - (far[2] + 0.5));
    assert.ok(cErr < 1e-9, `${label}: centroidErr=${cErr}`);
  }
});

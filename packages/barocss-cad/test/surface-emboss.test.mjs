import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  evaluateCadPart,
  evaluateSurface,
  loadCadPart,
  massPropertiesOf,
  outputOf,
  saveCadPart,
  surfaceDomain,
  tessellateBrep,
} from '../dist/index.js';

function docOf(features) {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

function solidOf(snapshot, id) {
  const out = outputOf(snapshot, id);
  assert.ok(out && out.brep, `expected brep output ${id}`);
  return out;
}

function volumeOf(out) {
  return massPropertiesOf(out).volume;
}

function assertStrictValidAndTessellates(out, label) {
  const chk = checkBrep(out.brep, { strict: true });
  assert.equal(chk.valid, true, `${label}: expected strict checkBrep valid, got: ${chk.issues.join('; ')}`);
  assert.ok(out.brep.bodies.length === 1 && out.brep.shells.length === 1 && out.brep.shells[0].closed, `${label}: closed single shell`);
  const mesh = tessellateBrep(out.brep);
  assert.ok(mesh.positions.length > 0 && mesh.indices.length > 0, `${label}: tessellation produces geometry`);
  return mesh;
}

function revolveSphere(id = 'sph', radius = 25) {
  return [
    {
      id: `${id}_sk`,
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [0, -radius] },
        { kind: 'arc', start: [0, radius], center: [0, 0], direction: 'cw' },
      ],
    },
    { id, kind: 'revolve', sketch: `${id}_sk`, axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ];
}

function revolveCone(id = 'cone', rBot = 24, rTop = 10, height = 36) {
  return [
    {
      id: `${id}_sk`,
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [rBot, 0] },
        { kind: 'line', start: [rTop, height] },
        { kind: 'line', start: [0, height] },
      ],
    },
    { id, kind: 'revolve', sketch: `${id}_sk`, axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ];
}

function revolveTorus(id = 'torus', majorR = 26, minorR = 10) {
  return [
    {
      id: `${id}_sk`,
      kind: 'sketch',
      profile: 'circle',
      center: [majorR, 0],
      radius: minorR,
    },
    { id, kind: 'revolve', sketch: `${id}_sk`, axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ];
}

function smoothLoftHousing(id = 'loft') {
  return [
    { id: `${id}_s0`, kind: 'sketch', profile: 'circle', center: [0, 0], radius: 24 },
    { id: `${id}_s1`, kind: 'sketch', profile: 'circle', center: [0, 0], radius: 30 },
    { id: `${id}_s2`, kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    {
      id,
      kind: 'loft',
      sections: [
        { sketch: `${id}_s0`, z: 0 },
        { sketch: `${id}_s1`, z: 22 },
        { sketch: `${id}_s2`, z: 44 },
      ],
      smooth: true,
    },
  ];
}

function torusSubdCage(R = 24, r = 10, nu = 8, nv = 8) {
  const positions = [];
  const faces = [];
  for (let i = 0; i < nu; i++) {
    const u = (2 * Math.PI * i) / nu;
    const cu = Math.cos(u), su = Math.sin(u);
    for (let j = 0; j < nv; j++) {
      const v = (2 * Math.PI * j) / nv;
      const rr = R + r * Math.cos(v);
      positions.push(rr * cu, rr * su, r * Math.sin(v));
    }
  }
  for (let i = 0; i < nu; i++) {
    const i1 = (i + 1) % nu;
    for (let j = 0; j < nv; j++) {
      const j1 = (j + 1) % nv;
      faces.push([i * nv + j, i1 * nv + j, i1 * nv + j1, i * nv + j1]);
    }
  }
  return { positions, faces };
}

function roundedCubeSubdCage(half = 24) {
  const h = half;
  return {
    positions: [
      -h, -h, -h,  h, -h, -h,  h,  h, -h, -h,  h, -h,
      -h, -h,  h,  h, -h,  h,  h,  h,  h, -h,  h,  h,
    ],
    faces: [
      [0, 3, 2, 1],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
    ],
  };
}

test('sphere: conformal emboss, deboss, and split-face (single half + seam-crossing across both halves)', () => {
  const baseSnap = evaluateCadPart(docOf(revolveSphere('sph', 25)));
  const baseOut = solidOf(baseSnap, 'sph');
  const baseVol = volumeOf(baseOut);
  const sphereFaceNames = baseOut.brep.faces.map(f => f.name);
  assert.equal(sphereFaceNames.length, 2);

  const singleSnap = evaluateCadPart(docOf([
    ...revolveSphere('sph', 25),
    {
      id: 'bossSk',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 5,
      plane: { origin: [0, 0, 35], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    // Multi-half seam-crossing sketch centered on +X (0, 0 in YZ plane, crossing z = 0 meridian seam between both sphere halves!)
    {
      id: 'seamSk',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 5,
      plane: { origin: [35, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
    },
    {
      id: 'emb',
      kind: 'surface-emboss',
      target: 'sph',
      faces: sphereFaceNames,
      sketch: 'bossSk',
      mode: 'emboss',
      depth: 3,
      projection: 'along-direction',
    },
    {
      id: 'seamEmb',
      kind: 'surface-emboss',
      target: 'sph',
      faces: sphereFaceNames,
      sketch: 'seamSk',
      mode: 'emboss',
      depth: 2.5,
      projection: 'along-direction',
      direction: [-1, 0, 0],
    },
    {
      id: 'deb',
      kind: 'surface-emboss',
      target: 'sph',
      faces: sphereFaceNames,
      sketch: 'bossSk',
      mode: 'deboss',
      depth: 2.5,
      projection: 'closest-point',
    },
    {
      id: 'spl',
      kind: 'surface-emboss',
      target: 'sph',
      faces: sphereFaceNames,
      sketch: 'bossSk',
      mode: 'split-face',
      projection: 'along-direction',
    },
  ]));

  const embOut = solidOf(singleSnap, 'emb');
  const seamOut = solidOf(singleSnap, 'seamEmb');
  const debOut = solidOf(singleSnap, 'deb');
  const splOut = solidOf(singleSnap, 'spl');

  assertStrictValidAndTessellates(embOut, 'sphere emboss');
  assertStrictValidAndTessellates(seamOut, 'sphere seam-crossing emboss');
  assertStrictValidAndTessellates(debOut, 'sphere deboss');
  assertStrictValidAndTessellates(splOut, 'sphere split-face');

  assert.ok(volumeOf(embOut) > baseVol + 100, `expected sphere emboss volume (${volumeOf(embOut)}) > base (${baseVol})`);
  assert.ok(volumeOf(seamOut) > baseVol + 100, 'sphere seam-crossing emboss increases volume');
  assert.ok(volumeOf(debOut) < baseVol - 50, `expected sphere deboss volume (${volumeOf(debOut)}) < base (${baseVol})`);
  assert.ok(Math.abs(volumeOf(splOut) - baseVol) < 1e-3, 'split-face preserves volume');
  assert.ok(embOut.surfaceEmboss.embossedFaces.length >= 1);
  assert.ok(embOut.surfaceEmboss.wallFaces.length >= 2);
  assert.equal(splOut.surfaceEmboss.wallFaces.length, 0);
});

test('loft: smooth freeform curved NURBS housing emboss, deboss, and split-face (strict:true)', () => {
  const baseSnap = evaluateCadPart(docOf(smoothLoftHousing('loft')));
  const baseOut = solidOf(baseSnap, 'loft');
  const baseVol = volumeOf(baseOut);
  const sideFaces = baseOut.brep.faces.filter(f => f.name.startsWith('loft.side')).map(f => f.name);
  assert.ok(sideFaces.length >= 1);

  const snap = evaluateCadPart(docOf([
    ...smoothLoftHousing('loft'),
    {
      id: 'rectSk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-6, 14],
      max: [6, 30],
      plane: { origin: [0, 40, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    {
      id: 'emb',
      kind: 'surface-emboss',
      target: 'loft',
      faces: sideFaces,
      sketch: 'rectSk',
      mode: 'emboss',
      depth: 2.5,
      projection: 'along-direction',
      direction: [0, -1, 0],
    },
    {
      id: 'deb',
      kind: 'surface-emboss',
      target: 'loft',
      faces: sideFaces,
      sketch: 'rectSk',
      mode: 'deboss',
      depth: 2.0,
      projection: 'closest-point',
    },
    {
      id: 'spl',
      kind: 'surface-emboss',
      target: 'loft',
      faces: sideFaces,
      sketch: 'rectSk',
      mode: 'split-face',
      projection: 'along-direction',
      direction: [0, -1, 0],
    },
  ]));

  const embOut = solidOf(snap, 'emb');
  const debOut = solidOf(snap, 'deb');
  const splOut = solidOf(snap, 'spl');

  assertStrictValidAndTessellates(embOut, 'loft emboss');
  assertStrictValidAndTessellates(debOut, 'loft deboss');
  assertStrictValidAndTessellates(splOut, 'loft split-face');

  assert.ok(volumeOf(embOut) > baseVol + 50, 'loft emboss increases volume');
  assert.ok(volumeOf(debOut) < baseVol - 50, 'loft deboss decreases volume');
  assert.ok(Math.abs(volumeOf(splOut) - baseVol) < 1e-2, 'loft split-face preserves volume');
});

test('SubD: bicubic torus cage + SD2 extraordinary cap cube emboss, deboss, and split-face (strict:true)', () => {
  // 1. Regular bicubic SubD torus patches (multi-patch crossing!)
  const torusBaseSnap = evaluateCadPart(docOf([
    { id: 'ring', kind: 'subd', cage: torusSubdCage(24, 10, 8, 8) },
  ]));
  const torusBase = solidOf(torusBaseSnap, 'ring');
  const torusVol = volumeOf(torusBase);
  const topRingPatches = torusBase.brep.faces
    .filter(f => {
      const pts = f.surface.controlPoints.flat();
      const maxX = Math.max(...pts.map(p => p[0]));
      const maxZ = Math.max(...pts.map(p => p[2]));
      const dom = surfaceDomain(f.surface);
      const mid = evaluateSurface(f.surface, 0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]));
      return maxX > 15 && (maxZ > 3 || mid[2] > -1);
    })
    .map(f => f.name);
  assert.ok(topRingPatches.length >= 2);

  const torusSnap = evaluateCadPart(docOf([
    { id: 'ring', kind: 'subd', cage: torusSubdCage(24, 10, 8, 8) },
    {
      id: 'padSk',
      kind: 'sketch',
      profile: 'circle',
      center: [24, 0],
      radius: 4.5,
      plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    {
      id: 'emb',
      kind: 'surface-emboss',
      target: 'ring',
      faces: topRingPatches,
      sketch: 'padSk',
      mode: 'emboss',
      depth: 2.0,
      projection: 'along-direction',
      direction: [0, 0, -1],
    },
    {
      id: 'deb',
      kind: 'surface-emboss',
      target: 'ring',
      faces: topRingPatches,
      sketch: 'padSk',
      mode: 'deboss',
      depth: 1.8,
      projection: 'closest-point',
    },
    {
      id: 'spl',
      kind: 'surface-emboss',
      target: 'ring',
      faces: topRingPatches,
      sketch: 'padSk',
      mode: 'split-face',
      projection: 'along-direction',
      direction: [0, 0, -1],
    },
  ]));

  const embTorus = solidOf(torusSnap, 'emb');
  const debTorus = solidOf(torusSnap, 'deb');
  const splTorus = solidOf(torusSnap, 'spl');

  assertStrictValidAndTessellates(embTorus, 'SubD torus emboss');
  assertStrictValidAndTessellates(debTorus, 'SubD torus deboss');
  assertStrictValidAndTessellates(splTorus, 'SubD torus split-face');
  assert.ok(volumeOf(embTorus) > torusVol + 20, 'SubD torus emboss adds volume');
  assert.ok(volumeOf(debTorus) < torusVol - 20, 'SubD torus deboss removes volume');

  // 2. SD2 extraordinary cube cage (caps!)
  const cubeBaseSnap = evaluateCadPart(docOf([
    { id: 'sd2', kind: 'subd', cage: roundedCubeSubdCage(24) },
  ]));
  const cubeBase = solidOf(cubeBaseSnap, 'sd2');
  const topSd2Faces = cubeBase.brep.faces
    .filter(f => f.surface.controlPoints.flat().reduce((s, p) => s + p[2], 0) / f.surface.controlPoints.flat().length > 8)
    .map(f => f.name);
  assert.ok(topSd2Faces.length >= 4);

  const sd2Snap = evaluateCadPart(docOf([
    { id: 'sd2', kind: 'subd', cage: roundedCubeSubdCage(24) },
    {
      id: 'capSk',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 5.5,
      plane: { origin: [0, 0, 26], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    {
      id: 'embSd2',
      kind: 'surface-emboss',
      target: 'sd2',
      faces: topSd2Faces,
      sketch: 'capSk',
      mode: 'emboss',
      depth: 2.2,
      projection: 'along-direction',
      direction: [0, 0, -1],
    },
  ]));
  const sd2Emb = solidOf(sd2Snap, 'embSd2');
  assertStrictValidAndTessellates(sd2Emb, 'SubD SD2 cap emboss');
  assert.ok(volumeOf(sd2Emb) > volumeOf(cubeBase) + 30);
});

test('analytic cylinder, cone, and torus: emboss & deboss strict validity', () => {
  const cylSnap = evaluateCadPart(docOf([
    { id: 'cSk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'cyl', kind: 'extrude', sketch: 'cSk', height: 40 },
    {
      id: 'bossSk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-5, 10],
      max: [5, 28],
      plane: { origin: [0, 30, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    {
      id: 'cylEmb',
      kind: 'surface-emboss',
      target: 'cyl',
      faces: ['cyl.side0'],
      sketch: 'bossSk',
      mode: 'emboss',
      depth: 2.5,
      projection: 'closest-point',
    },
    {
      id: 'cylDeb',
      kind: 'surface-emboss',
      target: 'cyl',
      faces: ['cyl.side0'],
      sketch: 'bossSk',
      mode: 'deboss',
      depth: 2.5,
      projection: 'along-direction',
      direction: [0, -1, 0],
    },
  ]));
  assertStrictValidAndTessellates(solidOf(cylSnap, 'cylEmb'), 'cylinder emboss');
  assertStrictValidAndTessellates(solidOf(cylSnap, 'cylDeb'), 'cylinder deboss');

  const coneBase = solidOf(evaluateCadPart(docOf(revolveCone('cone', 24, 12, 36))), 'cone');
  const coneWalls = coneBase.brep.faces.filter(f => f.name.includes('side1')).map(f => f.name);
  const coneSnap = evaluateCadPart(docOf([
    ...revolveCone('cone', 24, 12, 36),
    {
      id: 'cBoss',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 18],
      radius: 4,
      plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    {
      id: 'coneEmb',
      kind: 'surface-emboss',
      target: 'cone',
      faces: coneWalls.length ? coneWalls : coneBase.brep.faces.map(f => f.name),
      sketch: 'cBoss',
      mode: 'emboss',
      depth: 2,
      projection: 'along-direction',
      direction: [0, 0, -1],
    },
  ]));
  assertStrictValidAndTessellates(solidOf(coneSnap, 'coneEmb'), 'cone emboss');

  const torBase = solidOf(evaluateCadPart(docOf(revolveTorus('tor', 26, 10))), 'tor');
  const torFaces = torBase.brep.faces.map(f => f.name);
  const torSnap = evaluateCadPart(docOf([
    ...revolveTorus('tor', 26, 10),
    {
      id: 'tBoss',
      kind: 'sketch',
      profile: 'circle',
      center: [26, 0],
      radius: 4,
      plane: { origin: [0, 20, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    {
      id: 'torEmb',
      kind: 'surface-emboss',
      target: 'tor',
      faces: torFaces,
      sketch: 'tBoss',
      mode: 'emboss',
      depth: 2,
      projection: 'along-direction',
      direction: [0, -1, 0],
    },
  ]));
  assertStrictValidAndTessellates(solidOf(torSnap, 'torEmb'), 'torus emboss');
});

test('holes and multi-sketch (text glyph island pattern) on curved sphere', () => {
  const sphFaces = solidOf(evaluateCadPart(docOf(revolveSphere('sph', 28))), 'sph').brep.faces.map(f => f.name);
  const snap = evaluateCadPart(docOf([
    ...revolveSphere('sph', 28),
    // Outer ring with circular hole (letter 'O' / washer style)
    {
      id: 'ringO',
      kind: 'sketch',
      profile: 'loop',
      segments: [{ kind: 'arc', start: [3, 0], center: [-3, 0], direction: 'ccw' }],
      holes: [[{ kind: 'arc', start: [-0.5, 0], center: [-3, 0], direction: 'cw' }]],
      plane: { origin: [0, 0, 35], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    // Second disjoint island ('I' bar)
    {
      id: 'barI',
      kind: 'sketch',
      profile: 'rectangle',
      min: [5.5, -5],
      max: [8.5, 5],
      plane: { origin: [0, 0, 35], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    {
      id: 'logo',
      kind: 'surface-emboss',
      target: 'sph',
      faces: sphFaces,
      sketches: ['ringO', 'barI'],
      mode: 'emboss',
      depth: 2,
      projection: 'along-direction',
      direction: [0, 0, -1],
    },
  ]));
  const logoOut = solidOf(snap, 'logo');
  assertStrictValidAndTessellates(logoOut, 'sphere multi-glyph with hole');
});

test('deterministic typed refusals: miss, off-surface, silhouette, extreme curvature fold, crease, self-intersect', () => {
  const sphFaces = solidOf(evaluateCadPart(docOf(revolveSphere('sph', 20))), 'sph').brep.faces.map(f => f.name);

  // 1. Complete miss
  assert.throws(() => evaluateCadPart(docOf([
    ...revolveSphere('sph', 20),
    {
      id: 'missSk',
      kind: 'sketch',
      profile: 'circle',
      center: [60, 0],
      radius: 4,
      plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    {
      id: 'op',
      kind: 'surface-emboss',
      target: 'sph',
      faces: sphFaces,
      sketch: 'missSk',
      mode: 'emboss',
      depth: 2,
      projection: 'along-direction',
      direction: [0, 0, -1],
    },
  ])), e => /SURFACE_EMBOSS_MISS|SURFACE_EMBOSS_OFF_SURFACE/.test(e.message));

  // 2. Partially off-surface (leaves single half-sphere boundary along z = 0 equator when crossing +X)
  assert.throws(() => evaluateCadPart(docOf([
    ...revolveSphere('sph', 20),
    {
      id: 'partSk',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 6,
      plane: { origin: [30, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
    },
    {
      id: 'op',
      kind: 'surface-emboss',
      target: 'sph',
      faces: [sphFaces[0]],
      sketch: 'partSk',
      mode: 'emboss',
      depth: 2,
      projection: 'along-direction',
      direction: [-1, 0, 0],
    },
  ])), e => /SURFACE_EMBOSS_OFF_SURFACE|SURFACE_EMBOSS_MISS/.test(e.message));

  // 3. Silhouette horizon fold (circle radius > sphere radius crosses horizon silhouette)
  assert.throws(() => evaluateCadPart(docOf([
    ...revolveSphere('sph', 20),
    {
      id: 'silSk',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 22,
      plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    {
      id: 'op',
      kind: 'surface-emboss',
      target: 'sph',
      faces: sphFaces,
      sketch: 'silSk',
      mode: 'emboss',
      depth: 2,
      projection: 'along-direction',
      direction: [0, 0, -1],
    },
  ])), e => /SURFACE_EMBOSS_MISS|SURFACE_EMBOSS_OFF_SURFACE|SURFACE_EMBOSS_SILHOUETTE/.test(e.message));

  // 4. Extreme curvature self-intersection (deboss depth >= sphere radius)
  assert.throws(() => evaluateCadPart(docOf([
    ...revolveSphere('sph', 20),
    {
      id: 'okSk',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 4,
      plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    {
      id: 'op',
      kind: 'surface-emboss',
      target: 'sph',
      faces: sphFaces,
      sketch: 'okSk',
      mode: 'deboss',
      depth: 21,
      projection: 'closest-point',
    },
  ])), e => /SURFACE_EMBOSS_SELF_INTERSECT/.test(e.message));

  // 5. Self-intersecting 2D bowtie profile
  assert.throws(() => evaluateCadPart(docOf([
    ...revolveSphere('sph', 20),
    {
      id: 'bow',
      kind: 'sketch',
      profile: 'polygon',
      points: [[-4, -4], [4, 4], [4, -4], [-4, 4]],
      plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    {
      id: 'op',
      kind: 'surface-emboss',
      target: 'sph',
      faces: sphFaces,
      sketch: 'bow',
      mode: 'emboss',
      depth: 2,
      projection: 'along-direction',
      direction: [0, 0, -1],
    },
  ])), e => /SURFACE_EMBOSS_SELF_INTERSECT/.test(e.message));

  // 6. Sharp 90-degree crease between box faces
  assert.throws(() => evaluateCadPart(docOf([
    { id: 'bSk', kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] },
    { id: 'box', kind: 'extrude', sketch: 'bSk', height: 20 },
    {
      id: 'edgeSk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-5, 10],
      max: [5, 22],
      plane: { origin: [0, 0, 28], normal: [0, 1, 1], xAxis: [1, 0, 0] },
    },
    {
      id: 'op',
      kind: 'surface-emboss',
      target: 'box',
      faces: ['box.top', 'box.side2'],
      sketch: 'edgeSk',
      mode: 'emboss',
      depth: 2,
      projection: 'closest-point',
    },
  ])), e => /SURFACE_EMBOSS_CREASE|SURFACE_EMBOSS_OFF_SURFACE/.test(e.message));
});

function assertCylinderDebossGeometryAndClearance(out, mesh, {
  outerR,
  floorR,
  boreCenter,
  boreR,
  xRange,
  zRange,
  minExpectedBoreClearance,
  baseVol,
}) {
  const [bx, by] = boreCenter;
  const [xMin, xMax] = xRange;
  const [zLo, zHi] = zRange;
  const capNames = new Set(out.surfaceEmboss.embossedFaces);
  const wallNames = new Set(out.surfaceEmboss.wallFaces);
  assert.ok(capNames.size >= 1, 'expected pocket floor cap face(s)');
  assert.ok(wallNames.size >= 4, 'expected pocket wall face(s)');

  const faceById = new Map(out.brep.faces.map(f => [f.id, f]));
  const capFaceIds = new Set();
  const wallFaceIds = new Set();
  const boreFaceIds = new Set();

  for (const f of out.brep.faces) {
    if (capNames.has(f.name)) {
      capFaceIds.add(f.id);
      const dom = surfaceDomain(f.surface);
      for (const uf of [0.1, 0.5, 0.9]) {
        const u = dom.u[0] + (dom.u[1] - dom.u[0]) * uf;
        for (const vf of [0.1, 0.5, 0.9]) {
          const v = dom.v[0] + (dom.v[1] - dom.v[0]) * vf;
          const pt = evaluateSurface(f.surface, u, v);
          assert.ok(Math.abs(Math.hypot(pt[0], pt[1]) - floorR) <= 1e-6, `cap surface radius ${Math.hypot(pt[0], pt[1])} != ${floorR}`);
        }
      }
    } else if (wallNames.has(f.name)) {
      wallFaceIds.add(f.id);
    } else if (f.name?.startsWith('bore.')) {
      boreFaceIds.add(f.id);
    }
  }
  assert.ok(boreFaceIds.size >= 2, 'expected bore faces preserved');

  let observedMinBoreClearance = Infinity;
  let checkedCapTris = 0;
  let checkedWallTris = 0;
  for (const mf of mesh.faces) {
    const isCap = capFaceIds.has(mf.faceId);
    const isWall = wallFaceIds.has(mf.faceId);
    const isBore = boreFaceIds.has(mf.faceId);
    if (!isCap && !isWall && !isBore) continue;

    for (let vi = mf.vertexOffset; vi < mf.vertexOffset + mf.vertexCount; vi++) {
      const x = mesh.positions[3 * vi];
      const y = mesh.positions[3 * vi + 1];
      const z = mesh.positions[3 * vi + 2];
      if (isBore) {
        assert.ok(Math.abs(Math.hypot(x - bx, y - by) - boreR) <= 1e-6, `bore vertex off cylinder r=${boreR}`);
      } else {
        const clearance = Math.hypot(x - bx, y - by) - boreR;
        observedMinBoreClearance = Math.min(observedMinBoreClearance, clearance);
        if (isCap) {
          assert.ok(Math.abs(Math.hypot(x, y) - floorR) <= 1e-6, `trimmed cap vertex radius ${Math.hypot(x, y)} != ${floorR}`);
          assert.ok(z >= zLo - 1e-6 && z <= zHi + 1e-6, `trimmed cap vertex z=${z} outside [${zLo}, ${zHi}]`);
        }
      }
    }

    for (let ti = mf.indexOffset; ti < mf.indexOffset + mf.indexCount; ti += 3) {
      const i0 = 3 * mesh.indices[ti];
      const i1 = 3 * mesh.indices[ti + 1];
      const i2 = 3 * mesh.indices[ti + 2];
      const cx = (mesh.positions[i0] + mesh.positions[i1] + mesh.positions[i2]) / 3;
      const cy = (mesh.positions[i0 + 1] + mesh.positions[i1 + 1] + mesh.positions[i2 + 1]) / 3;
      if (isCap || isWall) {
        observedMinBoreClearance = Math.min(observedMinBoreClearance, Math.hypot(cx - bx, cy - by) - boreR);
        if (isCap) checkedCapTris++;
        if (isWall) checkedWallTris++;
      }
      if (faceById.get(mf.faceId)?.analytic?.kind === 'cylinder' && isCap) {
        assert.ok(Math.hypot(cx, cy) <= floorR + 1e-6);
      }
    }
  }
  assert.ok(checkedCapTris > 0 && checkedWallTris > 0);
  assert.ok(
    observedMinBoreClearance >= minExpectedBoreClearance,
    `expected bore clearance >= ${minExpectedBoreClearance} mm, got ${observedMinBoreClearance} mm`,
  );

  const dTheta = Math.asin(xMax / outerR) - Math.asin(xMin / outerR);
  const expectedPocketVol = 0.5 * (outerR * outerR - floorR * floorR) * dTheta * (zHi - zLo);
  const actualRemoved = baseVol - volumeOf(out);
  assert.ok(
    Math.abs(actualRemoved - expectedPocketVol) <= 1.0,
    `removed volume ${actualRemoved.toFixed(3)} mm^3 != expected ${expectedPocketVol.toFixed(3)} mm^3`,
  );
}

test('#1279: conformal deboss detects partial and full breakthroughs into eccentric bore without false refusals', () => {
  const makeDoc = (boreCenter, depth, rectMin = [5, 10], rectMax = [15, 28], holeOpts = {}) => docOf([
    { id: 'cSk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'cyl', kind: 'extrude', sketch: 'cSk', height: 40 },
    { id: 'bore', kind: 'hole', target: 'cyl', face: 'cyl.top', center: boreCenter, radius: 10, ...holeOpts },
    {
      id: 'rectSk',
      kind: 'sketch',
      profile: 'rectangle',
      min: rectMin,
      max: rectMax,
      plane: { origin: [0, 30, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    {
      id: 'deb',
      kind: 'surface-emboss',
      target: 'bore',
      faces: ['cyl.side0#2'],
      sketch: 'rectSk',
      mode: 'deboss',
      depth,
      projection: 'along-direction',
      direction: [0, -1, 0],
    },
  ]);

  const baseSnap = evaluateCadPart(docOf([
    { id: 'cSk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'cyl', kind: 'extrude', sketch: 'cSk', height: 40 },
    { id: 'bore', kind: 'hole', target: 'cyl', face: 'cyl.top', center: [0, 7], radius: 10 },
  ]));
  const baseVol = volumeOf(solidOf(baseSnap, 'bore'));

  // 1. Exact #1279 4 mm partial breakthrough -> MUST refuse with SURFACE_EMBOSS_SELF_INTERSECT
  assert.throws(
    () => evaluateCadPart(makeDoc([0, 7], 4)),
    e => /SURFACE_EMBOSS_SELF_INTERSECT/.test(e.message),
  );

  // 2. 5 mm full breakthrough control -> MUST refuse with SURFACE_EMBOSS_SELF_INTERSECT
  assert.throws(
    () => evaluateCadPart(makeDoc([0, 7], 5)),
    e => /SURFACE_EMBOSS_SELF_INTERSECT/.test(e.message),
  );

  // 3. 2.5 mm positive control -> succeeds validly with independent cylinder & bore clearance verification + round-trip
  const snap25 = evaluateCadPart(makeDoc([0, 7], 2.5));
  const out25 = solidOf(snap25, 'deb');
  const mesh25 = assertStrictValidAndTessellates(out25, '#1279 2.5mm valid deboss');
  assertCylinderDebossGeometryAndClearance(out25, mesh25, {
    outerR: 20,
    floorR: 17.5,
    boreCenter: [0, 7],
    boreR: 10,
    xRange: [5, 15],
    zRange: [10, 28],
    minExpectedBoreClearance: 0.8,
    baseVol,
  });
  const reopened25 = loadCadPart(saveCadPart(snap25));
  assert.deepEqual(outputOf(reopened25, 'deb').brep, out25.brep);

  // 4. Eccentric bore moved clear of footprint to (0, -7) with 4 mm depth -> succeeds cleanly + round-trip
  const snapClear = evaluateCadPart(makeDoc([0, -7], 4));
  const outClear = solidOf(snapClear, 'deb');
  const meshClear = assertStrictValidAndTessellates(outClear, '#1279 bore moved to (0,-7) 4mm deboss');
  assertCylinderDebossGeometryAndClearance(outClear, meshClear, {
    outerR: 20,
    floorR: 16,
    boreCenter: [0, -7],
    boreR: 10,
    xRange: [5, 15],
    zRange: [10, 28],
    minExpectedBoreClearance: 10.0,
    baseVol,
  });
  const reopenedClear = loadCadPart(saveCadPart(snapClear));
  assert.deepEqual(outputOf(reopenedClear, 'deb').brep, outClear.brep);
});

test('#1279: small grazing corner/edge breakthroughs and partial emboss/narrow-pin collisions are refused', () => {
  // 1. Grazing edge/corner breakthrough: rectangle X=[6.4, 15] only clips ~0.048 mm into the bore at X < sqrt(8151)/14
  assert.throws(() => evaluateCadPart(docOf([
    { id: 'cSk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'cyl', kind: 'extrude', sketch: 'cSk', height: 40 },
    { id: 'bore', kind: 'hole', target: 'cyl', face: 'cyl.top', center: [0, 7], radius: 10 },
    {
      id: 'rectSk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [6.4, 10],
      max: [15, 28],
      plane: { origin: [0, 30, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    {
      id: 'deb',
      kind: 'surface-emboss',
      target: 'bore',
      faces: ['cyl.side0#2'],
      sketch: 'rectSk',
      mode: 'deboss',
      depth: 4,
      projection: 'along-direction',
      direction: [0, -1, 0],
    },
  ])), e => /SURFACE_EMBOSS_SELF_INTERSECT/.test(e.message));

  // 2. Corner-only breakthrough: blind bore from top stops at Z=27.9 (only grazes top corner Z=[27.9, 28.0]; center Z=19 is clear)
  assert.throws(() => evaluateCadPart(docOf([
    { id: 'cSk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'cyl', kind: 'extrude', sketch: 'cSk', height: 40 },
    { id: 'bore', kind: 'hole', target: 'cyl', face: 'cyl.top', center: [0, 7], radius: 10, depth: 12.1 },
    {
      id: 'rectSk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [5, 10],
      max: [15, 28],
      plane: { origin: [0, 30, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    {
      id: 'deb',
      kind: 'surface-emboss',
      target: 'bore',
      faces: ['cyl.side0#2'],
      sketch: 'rectSk',
      mode: 'deboss',
      depth: 4,
      projection: 'along-direction',
      direction: [0, -1, 0],
    },
  ])), e => /SURFACE_EMBOSS_SELF_INTERSECT/.test(e.message));

  // Positive control: blind bore clears top edge Z=28 by 0.5 mm -> succeeds cleanly + round-trip
  const blindClearSnap = evaluateCadPart(docOf([
    { id: 'cSk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'cyl', kind: 'extrude', sketch: 'cSk', height: 40 },
    { id: 'bore', kind: 'hole', target: 'cyl', face: 'cyl.top', center: [0, 7], radius: 10, depth: 11.5 },
    {
      id: 'rectSk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [5, 10],
      max: [15, 28],
      plane: { origin: [0, 30, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    {
      id: 'deb',
      kind: 'surface-emboss',
      target: 'bore',
      faces: ['cyl.side0#2'],
      sketch: 'rectSk',
      mode: 'deboss',
      depth: 4,
      projection: 'along-direction',
      direction: [0, -1, 0],
    },
  ]));
  const blindClearOut = solidOf(blindClearSnap, 'deb');
  assertStrictValidAndTessellates(blindClearOut, 'blind bore clear above Z=28');
  assert.deepEqual(outputOf(loadCadPart(saveCadPart(blindClearSnap)), 'deb').brep, blindClearOut.brep);

  // 3. Narrow blind pin strictly between interior ray grid lines caught by B-rep mesh self-intersection guard
  assert.throws(() => evaluateCadPart(docOf([
    { id: 'plateSk', kind: 'sketch', profile: 'rectangle', min: [-12, -12], max: [12, 12] },
    { id: 'plate', kind: 'extrude', sketch: 'plateSk', height: 10 },
    { id: 'pinHole', kind: 'hole', target: 'plate', face: 'plate.bottom', center: [1.0, 1.0], radius: 0.15, depth: 8 },
    {
      id: 'debSk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-9, -9],
      max: [9, 9],
      plane: { origin: [0, 0, 15], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    {
      id: 'op',
      kind: 'surface-emboss',
      target: 'pinHole',
      faces: ['plate.top'],
      sketch: 'debSk',
      mode: 'deboss',
      depth: 4,
      projection: 'along-direction',
      direction: [0, 0, -1],
    },
  ])), e => /SURFACE_EMBOSS_SELF_INTERSECT/.test(e.message));

  // 4. Partial-overlap emboss collision across a notched U-channel gap (center misses, bottom edge collides)
  assert.throws(() => evaluateCadPart(docOf([
    { id: 'uSk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0], [20, 20], [16, 20], [16, 4], [4, 4], [4, 20], [0, 20]] },
    { id: 'uch', kind: 'extrude', sketch: 'uSk', height: 20 },
    { id: 'nSk', kind: 'sketch', profile: 'rectangle', min: [15, 3], max: [21, 21], plane: { origin: [0, 0, 12], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'notch', kind: 'extrude', sketch: 'nSk', height: 10 },
    { id: 'uchCut', kind: 'difference', target: 'uch', tool: 'notch' },
    { id: 'bossSk', kind: 'sketch', profile: 'rectangle', min: [8, 11.5], max: [16, 18], plane: { origin: [8, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] } },
    { id: 'op', kind: 'surface-emboss', target: 'uchCut', faces: ['uch.side5'], sketch: 'bossSk', mode: 'emboss', depth: 13, projection: 'along-direction', direction: [-1, 0, 0] },
  ])), e => /SURFACE_EMBOSS_SELF_INTERSECT/.test(e.message));

  // Positive control: boss clears notched opposing flange above Z=12 -> succeeds cleanly + round-trip
  const uClearSnap = evaluateCadPart(docOf([
    { id: 'uSk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0], [20, 20], [16, 20], [16, 4], [4, 4], [4, 20], [0, 20]] },
    { id: 'uch', kind: 'extrude', sketch: 'uSk', height: 20 },
    { id: 'nSk', kind: 'sketch', profile: 'rectangle', min: [15, 3], max: [21, 21], plane: { origin: [0, 0, 12], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'notch', kind: 'extrude', sketch: 'nSk', height: 10 },
    { id: 'uchCut', kind: 'difference', target: 'uch', tool: 'notch' },
    { id: 'bossSk', kind: 'sketch', profile: 'rectangle', min: [8, 12.5], max: [16, 18], plane: { origin: [8, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] } },
    { id: 'op', kind: 'surface-emboss', target: 'uchCut', faces: ['uch.side5'], sketch: 'bossSk', mode: 'emboss', depth: 13, projection: 'along-direction', direction: [-1, 0, 0] },
  ]));
  const uClearOut = solidOf(uClearSnap, 'op');
  assertStrictValidAndTessellates(uClearOut, 'notched U-channel clear boss above Z=12');
  assert.deepEqual(outputOf(loadCadPart(saveCadPart(uClearSnap)), 'op').brep, uClearOut.brep);
});

test('surface-emboss consumes target solid when expect is omitted', () => {
  const snap = evaluateCadPart(docOf([
    ...revolveSphere('sph', 25),
    {
      id: 'bossSk',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 4,
      plane: { origin: [0, 0, 35], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    {
      id: 'emb',
      kind: 'surface-emboss',
      target: 'sph',
      faces: ['sph.side0#1', 'sph.side0#2'],
      sketch: 'bossSk',
      mode: 'emboss',
      depth: 2,
      projection: 'along-direction',
    },
  ]));
  const outs = snap.outputs ?? [];
  assert.equal(outs.length, 1, `expected target solid consumed leaving 1 output, got ${outs.length}`);
  assert.equal(outs[0].id, 'emb');
  assertStrictValidAndTessellates(outs[0], 'consumed sphere emboss');
});

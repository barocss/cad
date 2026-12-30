import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep, evaluateCadPart, exportStep, finishBrepEdges, importStep, tessellateBrep, transformBrep } from '../dist/index.js';

const a = [20, 20, 0], b = [44, 38, 0], tangent = [0.8, 0.6, 0];
const disk = { id: 's', kind: 'sketch', profile: 'circle', center: [7, 8], radius: 3 };
const sweep = { id: 'w', kind: 'sweep-curve', mode: 'exact-straight', sketch: 's', path: {
  degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [a, [32, 29, 0], b], weights: [1, 1, 1],
} };
const extrude = { id: 'e', kind: 'extrude', sketch: 's', height: 10 };
const brepOf = features => evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features }).outputs[0].brep;
const sub = (p, q) => p.map((x, i) => x - q[i]);
const scale = (p, k) => p.map(x => x * k);
const dot = (p, q) => p.reduce((sum, x, i) => sum + x * q[i], 0);
const unit = p => scale(p, 1 / Math.hypot(...p));
const vector = (data, i) => Array.from(data.subarray(3 * i, 3 * i + 3));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const near = (p, q, label) => assert.ok(Math.hypot(...sub(p, q)) <= 1e-9, `${label}: ${p} vs ${q}`);

test('the two ruled sweep halves use the same radial normal at each coincident mesh seam vertex', () => {
  const brep = brepOf([disk, sweep]), before = structuredClone(brep);
  for (const quality of [4, 8, 16]) {
    const mesh = tessellateBrep(brep, { segmentsPerQuarter: quality });
    const sides = mesh.faces.filter(face => face.kind === 'ruled');
    const caps = mesh.faces.filter(face => face.kind === 'planar');
    assert.equal(sides.length, 2);
    assert.equal(caps.length, 2);
    for (const face of sides) {
      assert.equal(face.vertexCount, 4 * quality + 2);
      assert.equal(face.indexCount, 12 * quality);
    }
    const seen = new Map();
    let shared = 0;
    for (const face of sides) for (let i = face.vertexOffset; i < face.vertexOffset + face.vertexCount; i++) {
      const p = vector(mesh.positions, i), normal = vector(mesh.normals, i), d = sub(p, a);
      const radial = sub(d, scale(tangent, dot(d, tangent)));
      assert.ok(Math.abs(Math.hypot(...radial) - 3) <= 1e-9);
      near(normal, unit(radial), 'cylindrical shading normal');
      assert.ok(Math.abs(dot(tangent, normal)) <= 1e-9);
      const key = p.join(','), previous = seen.get(key);
      if (previous) { near(normal, previous, 'matching shared-seam normal'); shared++; }
      else seen.set(key, normal);
    }
    assert.equal(shared, 4, 'two shared endpoint vertices on each of the two straight seams');
    for (const face of caps) {
      const name = brep.faces.find(f => f.id === face.faceId).name;
      const expected = scale(tangent, name === 'w.start' ? -1 : 1);
      for (let i = face.vertexOffset; i < face.vertexOffset + face.vertexCount; i++) near(vector(mesh.normals, i), expected, 'planar cap normal');
    }
  }
  assert.deepEqual(brep, before, 'tessellation does not mutate the native solid or its IDs');
});

test('ruled cylinder normals respect face sense on inward and reflected bore walls', () => {
  const ring = { ...disk, center: [0, 0], holes: [[{ kind: 'arc', start: [1, 0], center: [0, 0], direction: 'ccw' }]] };
  const original = brepOf([ring, extrude]);
  const translated = [41, 30, -10];
  const mirrored = transformBrep(original, { matrix: [-1, 0, 0, 0, 1, 0, 0, 0, 1], offset: translated });
  for (const [brep, centre] of [[original, [0, 0, 0]], [mirrored, translated]]) {
    const mesh = tessellateBrep(brep), sides = mesh.faces.filter(face => face.kind === 'ruled');
    assert.equal(sides.length, 4);
    let inward = 0, outward = 0;
    for (const face of sides) {
      const p = vector(mesh.positions, face.vertexOffset);
      const radius = Math.hypot(p[0] - centre[0], p[1] - centre[1]);
      const sign = radius < 2 ? -1 : 1;
      if (sign < 0) inward++; else outward++;
      for (let i = face.vertexOffset; i < face.vertexOffset + face.vertexCount; i++) {
        const [x, y] = vector(mesh.positions, i);
        near(vector(mesh.normals, i), scale(unit([x - centre[0], y - centre[1], 0]), sign), 'oriented bore normal');
      }
    }
    assert.deepEqual([inward, outward], [2, 2]);
  }
});

test('a translated ellipse retains its per-triangle fallback instead of getting cylindrical normals', () => {
  const ellipse = transformBrep(brepOf([{ ...disk, center: [0, 0] }, extrude]), { matrix: [2, 0, 0, 0, 1, 0, 0, 0, 1] });
  const mesh = tessellateBrep(ellipse), sides = mesh.faces.filter(face => face.kind === 'ruled');
  assert.equal(sides.length, 2);
  for (const f of sides) {
    const i = f.vertexOffset;
    let sum = [0, 0, 0];
    for (let k = f.indexOffset; k < f.indexOffset + f.indexCount; k += 3) {
      const indices = [...mesh.indices.subarray(k, k + 3)];
      if (!indices.includes(i)) continue;
      const [a, b, c] = indices.map(j => vector(mesh.positions, j));
      const n = cross(sub(b, a), sub(c, a));
      sum = sum.map((x, j) => x + n[j]);
    }
    near(vector(mesh.normals, i), unit(sum), 'noncircular ruled tessellation uses triangle normals');
  }
});

test('#6018: 3-station rounded-rect loft + top fillet preserves clean ruled horizontal strips with zero sideways sawtooth normal tilt', () => {
  const roundedRect = (w, h, r) => {
    const x = w / 2, y = h / 2;
    return [
      { kind: 'line', start: [-x + r, -y] },
      { kind: 'arc', start: [x - r, -y], center: [x - r, -y + r], direction: 'ccw' },
      { kind: 'line', start: [x, -y + r] },
      { kind: 'arc', start: [x, y - r], center: [x - r, y - r], direction: 'ccw' },
      { kind: 'line', start: [x - r, y] },
      { kind: 'arc', start: [-x + r, y], center: [-x + r, y - r], direction: 'ccw' },
      { kind: 'line', start: [-x, y - r] },
      { kind: 'arc', start: [-x, -y + r], center: [-x + r, -y + r], direction: 'ccw' },
    ];
  };
  const loftDoc = [
    { id: 's0', kind: 'sketch', profile: 'loop', segments: roundedRect(232, 164, 16) },
    { id: 's1', kind: 'sketch', profile: 'loop', segments: roundedRect(232, 164, 16) },
    { id: 's2', kind: 'sketch', profile: 'loop', segments: roundedRect(206, 138, 13) },
    {
      id: 'plinth',
      kind: 'loft',
      smooth: true,
      sections: [
        { sketch: 's0', z: 0 },
        { sketch: 's1', z: 7 },
        { sketch: 's2', z: 33 },
      ],
    },
  ];
  const base = brepOf(loftDoc);
  const topEdges = base.edges.filter(e => e.name?.includes('plinth.top')).map(e => e.name);
  const filleted = brepOf([...loftDoc, { id: 'f', kind: 'fillet', target: 'plinth', edges: topEdges, radius: 2.4 }]);
  const mesh = tessellateBrep(filleted, { segmentsPerQuarter: 8 });
  const faceById = new Map(filleted.faces.map(f => [f.id, f]));
  // Verify every flat-in-U ruled loft side (degreeU === 1, degreeV === 3) retains clean ruled strip tessellation
  const flatSides = filleted.faces.filter(f => f.name?.startsWith('plinth.side') && f.surface.degreeU === 1);
  assert.equal(flatSides.length, 4, `expected 4 flat-in-U loft sides, got ${flatSides.map(f => f.name).join(',')}`);
  for (const bf of flatSides) {
    const name = bf.name;
    const mf = mesh.faces.find(f => f.faceId === bf.id);
    assert.ok(mf, `missing tessellated face ${name}`);
    assert.equal(mf.kind, 'ruled', `${name} must retain ruled strip tessellation after top fillet`);
    let maxSpanZ = 0;
    let maxSideTilt = 0;
    // Detect whether the wall's horizontal ruling runs along X (side normal has nx === 0) or Y (ny === 0)
    const cp0 = bf.surface.controlPoints[0][0], cp1 = bf.surface.controlPoints[1][0];
    const isYWall = Math.abs(cp1[0] - cp0[0]) > Math.abs(cp1[1] - cp0[1]);
    for (let k = mf.indexOffset; k < mf.indexOffset + mf.indexCount; k += 3) {
      const i0 = mesh.indices[k], i1 = mesh.indices[k + 1], i2 = mesh.indices[k + 2];
      const p0 = vector(mesh.positions, i0), p1 = vector(mesh.positions, i1), p2 = vector(mesh.positions, i2);
      maxSpanZ = Math.max(maxSpanZ, Math.max(p0[2], p1[2], p2[2]) - Math.min(p0[2], p1[2], p2[2]));
      const tn = unit(cross(sub(p1, p0), sub(p2, p0)));
      maxSideTilt = Math.max(maxSideTilt, Math.abs(isYWall ? tn[0] : tn[1]));
      for (const vi of [i0, i1, i2]) {
        const vn = vector(mesh.normals, vi);
        maxSideTilt = Math.max(maxSideTilt, Math.abs(isYWall ? vn[0] : vn[1]));
      }
    }
    assert.ok(maxSideTilt < 1e-6, `${name} sideways sawtooth normal tilt ${maxSideTilt} >= 1e-6`);
    assert.ok(maxSpanZ <= 5.0, `${name} triangle Z-span ${maxSpanZ} mm exceeds 5.0 mm`);
  }
  assert.ok(faceById.size >= 18 && filleted.faces.some(f => f.name?.startsWith('f.face')));
});

test('#6002: sweep-curve 180-deg arch tightens path tessellation 3x with smooth <= 4 deg chords and closed manifold mesh', () => {
  const hw = 13, hh = 5, r = 4.5;
  const profSegs = [
    { kind: 'line', start: [-hw + r, -hh] },
    { kind: 'arc', start: [hw - r, -hh], center: [hw - r, -hh + r], direction: 'ccw' },
    { kind: 'line', start: [hw, -hh + r] },
    { kind: 'arc', start: [hw, hh - r], center: [hw - r, hh - r], direction: 'ccw' },
    { kind: 'line', start: [hw - r, hh] },
    { kind: 'arc', start: [-hw + r, hh], center: [-hw + r, hh - r], direction: 'ccw' },
    { kind: 'line', start: [-hw, hh - r] },
    { kind: 'arc', start: [-hw, -hh + r], center: [-hw + r, -hh + r], direction: 'ccw' },
  ];
  const w3 = 0.8047378541243649;
  const cubicArchPath = {
    degree: 3,
    knots: [0, 0, 0, 0, 0.5, 0.5, 0.5, 1, 1, 1, 1],
    controlPoints: [
      [-74, 0, 132], [-74, 0, 175.34819638439097], [-43.34819638439097, 0, 206], [0, 0, 206],
      [43.348196384390974, 0, 206], [74, 0, 175.34819638439097], [74, 0, 132],
    ],
    weights: [1, w3, w3, 1, w3, w3, 1],
  };
  const archBrep = brepOf([
    { id: 'prof', kind: 'sketch', profile: 'loop', segments: profSegs, plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] } },
    { id: 'band', kind: 'sweep-curve', sketch: 'prof', path: cubicArchPath },
  ]);
  assert.equal(checkBrep(archBrep, { strict: true }).valid, true);
  const vol = brepMassProperties(archBrep, 1).volume;
  const rtVol = brepMassProperties(importStep(exportStep(archBrep)), 1).volume;
  assert.ok(Math.abs(rtVol - vol) / vol < 1e-6, `STEP RT err: ${Math.abs(rtVol - vol) / vol}`);

  const checkArchSmoothness = (brep, label, xOff = 0, zCenter = 132) => {
    const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 });
    // Verify watertightness via 27-neighbor welded vertex indices: every undirected edge appears exactly twice
    const nVerts = mesh.positions.length / 3;
    const tol = 1e-4, tolSq = tol * tol;
    const buckets = new Map();
    const welded = new Int32Array(nVerts);
    const reps = [];
    for (let i = 0; i < nVerts; i++) {
      const px = mesh.positions[3 * i], py = mesh.positions[3 * i + 1], pz = mesh.positions[3 * i + 2];
      const gx = Math.floor(px / tol), gy = Math.floor(py / tol), gz = Math.floor(pz / tol);
      let hit = -1;
      for (let dx = -1; dx <= 1 && hit < 0; dx++) for (let dy = -1; dy <= 1 && hit < 0; dy++) for (let dz = -1; dz <= 1 && hit < 0; dz++) {
        const list = buckets.get(`${gx + dx},${gy + dy},${gz + dz}`);
        if (!list) continue;
        for (const rIdx of list) {
          const rx = reps[3 * rIdx] - px, ry = reps[3 * rIdx + 1] - py, rz = reps[3 * rIdx + 2] - pz;
          if (rx * rx + ry * ry + rz * rz <= tolSq) { hit = rIdx; break; }
        }
      }
      if (hit < 0) {
        hit = reps.length / 3;
        reps.push(px, py, pz);
        const hk = `${gx},${gy},${gz}`;
        const list = buckets.get(hk);
        if (list) list.push(hit); else buckets.set(hk, [hit]);
      }
      welded[i] = hit;
    }
    const edgeUse = new Map();
    for (let k = 0; k < mesh.indices.length; k += 3) {
      const vs = [welded[mesh.indices[k]], welded[mesh.indices[k + 1]], welded[mesh.indices[k + 2]]];
      for (let e = 0; e < 3; e++) {
        const a = vs[e], b = vs[(e + 1) % 3], ek = a < b ? `${a}|${b}` : `${b}|${a}`;
        edgeUse.set(ek, (edgeUse.get(ek) ?? 0) + 1);
      }
    }
    const nonManifold = [...edgeUse.values()].filter(c => c !== 2).length;
    assert.equal(nonManifold, 0, `${label}: expected closed watertight mesh, got ${nonManifold} non-manifold edges`);
    const angles = [];
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const x = mesh.positions[i] - xOff, z = mesh.positions[i + 2] - zCenter;
      if (Math.hypot(x, z) > 78.5 && z >= 0) angles.push(Math.atan2(z, x));
    }
    angles.sort((p, q) => p - q);
    const uniq = [];
    for (const a0 of angles) if (!uniq.length || Math.abs(a0 - uniq[uniq.length - 1]) > 1e-3) uniq.push(a0);
    let maxStepDeg = 0, maxSagitta = 0;
    for (let i = 1; i < uniq.length; i++) {
      const da = uniq[i] - uniq[i - 1];
      maxStepDeg = Math.max(maxStepDeg, da * 180 / Math.PI);
      maxSagitta = Math.max(maxSagitta, 79 * (1 - Math.cos(da / 2)));
    }
    assert.ok(uniq.length >= 48, `${label}: expected >= 48 arch stations across 180 deg, got ${uniq.length}`);
    assert.ok(maxStepDeg <= 4.0, `${label}: expected max chord step <= 4.0 deg, got ${maxStepDeg.toFixed(2)}`);
    assert.ok(maxSagitta <= 0.05, `${label}: expected max sagitta <= 0.05 mm, got ${maxSagitta.toFixed(4)}`);
  };

  checkArchSmoothness(archBrep, 'cubic-arch');
  // Translated sweep-curve preserves source.family === 'sweep-curve' and smooth arch tessellation
  const shiftedArch = transformBrep(archBrep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [50, -25, 10] });
  checkArchSmoothness(shiftedArch, 'translated-cubic-arch', 50, 142);
});

test('#6053: degree>=3 ruled NURBS extrusions and twisted lofts emit exact outward Su x Sv normals across G1 seams while preserving G0 kinks', () => {
  const mkCubicExtrude = (segments, plane = undefined, height = 5) => brepOf([
    { id: 'sk', kind: 'sketch', profile: 'loop', ...(plane ? { plane } : {}), segments },
    { id: 'e', kind: 'extrude', sketch: 'sk', height },
  ]);
  const inspectRuledNormals = (brep) => {
    const m = tessellateBrep(brep, { segmentsPerQuarter: 8 });
    const P = m.positions, N = m.normals, I = m.indices;
    let minSignedTriDot = Infinity, ruledCount = 0;
    const seamMap = new Map();
    const seamDots = [];
    for (const f of m.faces) {
      if (f.kind !== 'ruled') continue;
      ruledCount++;
      for (let t = f.indexOffset; t < f.indexOffset + f.indexCount; t += 3) {
        const a = I[t], b = I[t + 1], c = I[t + 2];
        const g = cross(sub(vector(P, b), vector(P, a)), sub(vector(P, c), vector(P, a)));
        const gl = Math.hypot(...g);
        if (gl <= 1e-12) continue;
        const ug = scale(g, 1 / gl);
        for (const vi of [a, b, c]) minSignedTriDot = Math.min(minSignedTriDot, dot(vector(N, vi), ug));
      }
      for (let vi = f.vertexOffset; vi < f.vertexOffset + f.vertexCount; vi++) {
        const p = vector(P, vi);
        const key = `${p[0].toFixed(4)},${p[1].toFixed(4)},${p[2].toFixed(4)}`;
        const n = vector(N, vi);
        if (seamMap.has(key)) seamDots.push(dot(n, seamMap.get(key)));
        else seamMap.set(key, n);
      }
    }
    return { ruledCount, minSignedTriDot, minSeamDot: Math.min(...seamDots), maxSeamDot: Math.max(...seamDots) };
  };

  // 1. Smooth closed G1 cubic extrusion (normal + mirrored det=-1): outward normals & 0-deg seam continuity
  const smoothCubic = mkCubicExtrude([
    { kind: 'nurbs', start: [10, 0], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[10, 0], [10, 8], [-10, 8], [-10, 0]], weights: [1, 1, 1, 1] },
    { kind: 'nurbs', start: [-10, 0], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[-10, 0], [-10, -8], [10, -8], [10, 0]], weights: [1, 1, 1, 1] },
  ]);
  for (const [lbl, body] of [
    ['smooth-cubic', smoothCubic],
    ['mirrored-cubic', transformBrep(smoothCubic, { matrix: [-1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [5, -3, 2] })],
  ]) {
    const s = inspectRuledNormals(body);
    assert.equal(s.ruledCount, 2, lbl);
    assert.ok(s.minSignedTriDot > 0.9, `${lbl}: expected outward normals, min dot=${s.minSignedTriDot}`);
    assert.ok(s.minSeamDot > 1 - 1e-6, `${lbl}: smooth G1 seam must match to 0 deg, got dot=${s.minSeamDot}`);
  }
  // Sharp cap edges chamfer cleanly with strict B-rep and lossless STEP round-trip
  const capEdges = smoothCubic.edges.filter(e => e.name?.includes('.top') || e.name?.includes('.bottom')).map(e => e.name);
  const chamfered = finishBrepEdges(smoothCubic, capEdges, 0.35, 'chamfer', 'ch_cubic');
  assert.equal(checkBrep(chamfered, { strict: true }).valid, true);
  const vCh = brepMassProperties(chamfered, 1).volume;
  const vChRt = brepMassProperties(importStep(exportStep(chamfered)), 1).volume;
  assert.ok(Math.abs(vCh - vChRt) / vCh < 1e-9);

  // 2. Teardrop cubic extrusion with 1 smooth G1 seam and 1 sharp G0 kink preserves sharp crease
  const kinkCubic = mkCubicExtrude([
    { kind: 'nurbs', start: [10, 0], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[10, 0], [2, 10], [-10, 8], [-10, 0]], weights: [1, 1, 1, 1] },
    { kind: 'nurbs', start: [-10, 0], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[-10, 0], [-10, -8], [2, -10], [10, 0]], weights: [1, 1, 1, 1] },
  ]);
  const kinkStats = inspectRuledNormals(kinkCubic);
  assert.ok(kinkStats.maxSeamDot > 1 - 1e-6, 'smooth seam stays G1 continuous');
  assert.ok(kinkStats.minSeamDot < 0.5, `sharp G0 kink must remain creased, got dot=${kinkStats.minSeamDot}`);

  // 3. Twisted cubic ruled loft exercises the gridded (gridRows > 0) exact ruled-normal branch
  const rotPt = (p, deg) => { const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r); return [p[0] * c - p[1] * s, p[0] * s + p[1] * c]; };
  const s1a = [[10, 0], [10, 8], [-10, 8], [-10, 0]].map(p => rotPt(p, 45));
  const s1b = [[-10, 0], [-10, -8], [10, -8], [10, 0]].map(p => rotPt(p, 45));
  const twisted = brepOf([
    {
      id: 's0', kind: 'sketch', profile: 'loop', segments: [
        { kind: 'nurbs', start: [10, 0], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[10, 0], [10, 8], [-10, 8], [-10, 0]], weights: [1, 1, 1, 1] },
        { kind: 'nurbs', start: [-10, 0], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[-10, 0], [-10, -8], [10, -8], [10, 0]], weights: [1, 1, 1, 1] },
      ],
    },
    {
      id: 's1', kind: 'sketch', profile: 'loop', plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] }, segments: [
        { kind: 'nurbs', start: s1a[0], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: s1a, weights: [1, 1, 1, 1] },
        { kind: 'nurbs', start: s1b[0], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: s1b, weights: [1, 1, 1, 1] },
      ],
    },
    { id: 'l', kind: 'loft', sections: [{ sketch: 's0' }, { sketch: 's1' }] },
  ]);
  const twStats = inspectRuledNormals(twisted);
  assert.ok(twStats.ruledCount >= 2);
  assert.ok(twStats.minSignedTriDot > 0.5, `twisted loft outward normals expected, got ${twStats.minSignedTriDot}`);
  assert.ok(twStats.minSeamDot > 0.99, `twisted loft smooth seams expected, got ${twStats.minSeamDot}`);
});

test('#6289: 360-degree revolved conical bevels emit exact analytical Su x Sv normals with zero seam split at y=0', () => {
  const dr = 50.8 - 46.2;
  const dz = 26.0 - 23.0;
  const hyp = Math.hypot(dr, dz);
  const expectedNr = dz / hyp;
  const expectedNz = dr / hyp;
  const collar = brepOf([
    {
      id: 'prof',
      kind: 'sketch',
      profile: 'loop',
      plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      segments: [
        { kind: 'line', start: [0, 0], end: [50.8, 0] },
        { kind: 'line', start: [50.8, 0], end: [50.8, 23.0] },
        { kind: 'line', start: [50.8, 23.0], end: [46.2, 26.0] },
        { kind: 'line', start: [46.2, 26.0], end: [46.2, 35.0] },
        { kind: 'line', start: [46.2, 35.0], end: [0, 35.0] },
        { kind: 'line', start: [0, 35.0], end: [0, 0] },
      ],
    },
    { id: 'rev', kind: 'revolve', sketch: 'prof', axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 },
  ]);
  const mesh = tessellateBrep(collar, { segmentsPerQuarter: 8 });
  const P = mesh.positions;
  const N = mesh.normals;
  const byPos = new Map();
  let coneVerts = 0;
  let maxAnalyticErr = 0;
  for (const f of mesh.faces) {
    for (let vi = f.vertexOffset; vi < f.vertexOffset + f.vertexCount; vi++) {
      const p = vector(P, vi);
      const n = vector(N, vi);
      if (p[2] < 22.9 || p[2] > 26.1 || Math.abs(n[2]) < 0.3 || Math.abs(n[2]) > 0.95) continue;
      coneVerts++;
      const r = Math.hypot(p[0], p[1]);
      const err = Math.hypot(n[0] - (p[0] / r) * expectedNr, n[1] - (p[1] / r) * expectedNr, n[2] - expectedNz);
      maxAnalyticErr = Math.max(maxAnalyticErr, err);
      const key = `${p[0].toFixed(2)},${p[1].toFixed(2)},${p[2].toFixed(2)}`;
      if (!byPos.has(key)) byPos.set(key, []);
      byPos.get(key).push(n);
    }
  }
  assert.ok(coneVerts >= 64, `expected >= 64 conical bevel vertices, got ${coneVerts}`);
  assert.ok(maxAnalyticErr < 1e-4, `conical bevel normals must match exact analytic normal, maxErr=${maxAnalyticErr}`);
  let maxSeamSplit = 0;
  let seamPairs = 0;
  for (const list of byPos.values()) {
    for (let i = 1; i < list.length; i++) {
      seamPairs++;
      maxSeamSplit = Math.max(maxSeamSplit, Math.hypot(...sub(list[0], list[i])));
    }
  }
  assert.ok(seamPairs >= 4, `expected >= 4 coincident seam pairs across y=0, got ${seamPairs}`);
  assert.ok(maxSeamSplit < 1e-6, `conical bevel seam normals must match exactly across y=0, got ${maxSeamSplit}`);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { sheetFlangeCommand } from '../src/app/sheetCommands';
import type { Ctx, HandleSpec, Values } from '../src/app/commands';
import type { StudioDoc } from '../src/doc/types';
import { cross, dot, len, sub, unit, type Vec3 } from '../src/engine/vec3';

const near = (actual: readonly number[], expected: readonly number[], tol = 1e-9, label = '') => {
  assert.equal(actual.length, expected.length, label);
  actual.forEach((value, axis) => {
    assert.ok(
      Number.isFinite(value) && Math.abs(value - expected[axis]) <= tol,
      `${label}[${axis}]: actual ${value} vs expected ${expected[axis]}`,
    );
  });
};

/** Rigid +90° rotation about world +X: [x, y, z] -> [x, -z, y]. */
const rotX90 = (v: readonly number[]): Vec3 => [v[0], -v[2], v[1]];

/** Independent Rodrigues evaluation of an arc handle tip at `degrees`. */
function arcTip(handle: HandleSpec, degrees: number): Vec3 {
  assert.ok(handle.arc, 'expected arc handle');
  const { centre: c, axis: k, from: f } = handle.arc;
  const r = sub(f, c);
  const a = degrees * Math.PI / 180;
  const co = Math.cos(a), si = Math.sin(a), d = dot(k, r);
  const cr = cross(k, r);
  return [
    c[0] + r[0] * co + cr[0] * si + k[0] * d * (1 - co),
    c[1] + r[1] * co + cr[1] * si + k[1] * d * (1 - co),
    c[2] + r[2] * co + cr[2] * si + k[2] * d * (1 - co),
  ];
}

/** Right-handed signed angle (deg) from unit radial `a` to unit radial `b` about unit `axis`. */
function signedTurnDeg(a: Vec3, b: Vec3, axis: Vec3): number {
  return Math.atan2(dot(axis, cross(a, b)), dot(a, b)) * 180 / Math.PI;
}

function makePlateDoc(opts: {
  plane?: { origin: Vec3; normal: Vec3; xAxis: Vec3 };
  reverse?: boolean;
  width?: number;
  depth?: number;
  thickness?: number;
  rotateY?: number;
  translate?: Vec3;
} = {}): StudioDoc {
  const nodes: StudioDoc['nodes'] = [
    {
      kind: 'sketch',
      id: 'n0',
      profile: 'rectangle',
      min: [0, 0],
      max: [opts.width ?? 40, opts.depth ?? 30],
      ...(opts.plane ? { plane: opts.plane } : {}),
    },
    {
      kind: 'sheet-base',
      id: 'n1',
      sketch: 0,
      thickness: opts.thickness ?? 1.5,
      bendRadius: 1.5,
      kFactor: 0.5,
      ...(opts.reverse ? { reverse: true } : {}),
    },
  ];
  let top = 1;
  if (opts.rotateY !== undefined) {
    nodes.push({ kind: 'rotate', id: `n${nodes.length}`, parent: { node: top, side: 'solid' }, axis: 'y', angle: opts.rotateY, pivot: [10, 20, 30] });
    top = nodes.length - 1;
  }
  if (opts.translate) {
    nodes.push({ kind: 'translate', id: `n${nodes.length}`, parent: { node: top, side: 'solid' }, offset: opts.translate });
    top = nodes.length - 1;
  }
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes,
    outputs: { b1: { node: top, side: 'solid' } },
    nextId: nodes.length,
  };
}

function ctxForEdge(doc: StudioDoc, edgeName: string): Ctx {
  const res = evaluateDoc(doc, 0);
  assert.ok(res.ok && res.bodies.length === 1, res.ok ? '' : res.error.title);
  const edgeIndex = res.bodies[0].mesh.edges.findIndex(e => e.names.includes(edgeName));
  assert.ok(edgeIndex >= 0, `expected edge ${edgeName}`);
  return {
    doc,
    bodies: res.bodies,
    selection: { faces: [], edges: [{ body: 0, edge: edgeIndex }], bodies: [] },
  };
}

function tipFaceOf(ctx: Ctx, values: Values) {
  const nextDoc = sheetFlangeCommand.build!(ctx, values);
  const res = evaluateDoc(nextDoc, 0);
  assert.ok(res.ok && res.bodies.length === 1, res.ok ? '' : res.error.title);
  const tip = res.bodies[0].mesh.faces.find(f => f.name.endsWith('.tip'));
  assert.ok(tip && tip.exact?.kind === 'plane', 'expected planar .tip face on built flange');
  return tip;
}

const XZ_PLANE = { origin: [0, 0, 0] as Vec3, normal: [0, -1, 0] as Vec3, xAxis: [1, 0, 0] as Vec3 };

test('#1090: paired XY vs XZ rotated (+90° about X) Flange handles are strictly rigid-rotation covariant', () => {
  const xyCtx = ctxForEdge(makePlateDoc(), 'n1.side0|n1.top');
  const xzCtx = ctxForEdge(makePlateDoc({ plane: XZ_PLANE }), 'n1.side0|n1.top');
  const defaults = sheetFlangeCommand.defaults!(xyCtx);

  const xyHandles = sheetFlangeCommand.handles!(xyCtx, defaults);
  const xzHandles = sheetFlangeCommand.handles!(xzCtx, defaults);
  assert.equal(xyHandles.length, 2);
  assert.equal(xzHandles.length, 2);

  const [xyLen, xyAng] = xyHandles;
  const [xzLen, xzAng] = xzHandles;

  // Verify exact XY coordinates and exact match against evaluated kernel .tip face.
  const xyTip = tipFaceOf(xyCtx, defaults);
  const xzTip = tipFaceOf(xzCtx, defaults);
  near(xyLen.at, [20, 0.75, 20], 1e-9, 'xyLen.at');
  near(xyLen.at, xyTip.centroid, 1e-9, 'xyLen.at == xyTip.centroid');
  near(xyLen.dir, [0, 0, 1], 1e-9, 'xyLen.dir');
  near(xyLen.dir, xyTip.exact!.kind === 'plane' ? xyTip.exact!.n : [], 1e-9, 'xyLen.dir == xyTip.n');

  near(xyAng.arc!.centre, [20, 0, 1.5], 1e-9, 'xyAng.centre');
  near(xyAng.arc!.axis, [-1, 0, 0], 1e-9, 'xyAng.axis');
  near(xyAng.arc!.from, [20, -12, 1.5], 1e-9, 'xyAng.from');
  near(arcTip(xyAng, 90), [20, 0, 13.5], 1e-9, 'xyAng.end(90)');
  assert.equal(xyAng.arc!.worldPlane, true);

  // Verify exact XZ coordinates and exact +90°-about-X covariance against XY control.
  near(xzLen.at, [20, -20, 0.75], 1e-9, 'xzLen.at');
  near(xzLen.at, rotX90(xyLen.at), 1e-9, 'xzLen.at == Rx90(xyLen.at)');
  near(xzLen.at, xzTip.centroid, 1e-9, 'xzLen.at == xzTip.centroid');
  near(xzLen.dir, [0, -1, 0], 1e-9, 'xzLen.dir');
  near(xzLen.dir, rotX90(xyLen.dir), 1e-9, 'xzLen.dir == Rx90(xyLen.dir)');
  near(xzLen.dir, xzTip.exact!.kind === 'plane' ? xzTip.exact!.n : [], 1e-9, 'xzLen.dir == xzTip.n');

  near(xzAng.arc!.centre, rotX90(xyAng.arc!.centre), 1e-9, 'xzAng.centre == Rx90(xyAng.centre)');
  near(xzAng.arc!.axis, rotX90(xyAng.arc!.axis), 1e-9, 'xzAng.axis == Rx90(xyAng.axis)');
  near(xzAng.arc!.from, rotX90(xyAng.arc!.from), 1e-9, 'xzAng.from == Rx90(xyAng.from)');
  near(arcTip(xzAng, 90), rotX90(arcTip(xyAng, 90)), 1e-9, 'xzAng.end(90) == Rx90(xyAng.end(90))');
  assert.equal(xzAng.arc!.worldPlane, true);

  // Signed drag verification:
  // 1) Length drag +4 mm along length.dir moves the anchor by +4 mm in the actual tip normal direction.
  const xzLen24 = sheetFlangeCommand.handles!(xzCtx, { ...defaults, length: 24 })[0];
  near(sub(xzLen24.at, xzLen.at), [0, -4, 0], 1e-9, 'xz length +4mm delta');
  assert.ok(Math.abs(dot(sub(xzLen24.at, xzLen.at), xzLen.dir) - 4) < 1e-9);

  // 2) Angle drag: rotating the XZ arc radial from 90° (-Y) toward 120° (folding over the plate, +Z) is +30°,
  //    and toward 45° (unfolding outward, -Z) is -45°.
  const r90 = unit(sub(arcTip(xzAng, 90), xzAng.arc!.centre));
  const r120 = unit(sub(arcTip(xzAng, 120), xzAng.arc!.centre));
  const r45 = unit(sub(arcTip(xzAng, 45), xzAng.arc!.centre));
  assert.ok(Math.abs(signedTurnDeg(r90, r120, xzAng.arc!.axis) - 30) < 1e-9, 'folding to 120° must be +30°');
  assert.ok(Math.abs(signedTurnDeg(r90, r45, xzAng.arc!.axis) - (-45)) < 1e-9, 'unfolding to 45° must be -45°');
});

test('#1090: reversed-skin controls (sheet-base reverse and opposite bottom skin) orient cleanly and covariantly', () => {
  // 1) Reversed sheet-base thickness side (reverse: true), still picking top skin n1.side0|n1.top
  const xyRevCtx = ctxForEdge(makePlateDoc({ reverse: true }), 'n1.side0|n1.top');
  const xzRevCtx = ctxForEdge(makePlateDoc({ plane: XZ_PLANE, reverse: true }), 'n1.side0|n1.top');
  const defaults = sheetFlangeCommand.defaults!(xyRevCtx);

  const [xyRevLen, xyRevAng] = sheetFlangeCommand.handles!(xyRevCtx, defaults);
  const [xzRevLen, xzRevAng] = sheetFlangeCommand.handles!(xzRevCtx, defaults);
  near(xyRevLen.at, tipFaceOf(xyRevCtx, defaults).centroid, 1e-9, 'xyRevLen.at == tip centroid');
  near(xzRevLen.at, tipFaceOf(xzRevCtx, defaults).centroid, 1e-9, 'xzRevLen.at == tip centroid');
  near(xzRevLen.at, rotX90(xyRevLen.at), 1e-9, 'xzRevLen.at covariance');
  near(xzRevLen.dir, rotX90(xyRevLen.dir), 1e-9, 'xzRevLen.dir covariance');
  near(xzRevAng.arc!.from, rotX90(xyRevAng.arc!.from), 1e-9, 'xzRevAng.from covariance');
  near(arcTip(xzRevAng, 90), rotX90(arcTip(xyRevAng, 90)), 1e-9, 'xzRevAng.end(90) covariance');

  // 2) Opposite skin edge n1.bottom|n1.side0 on XY (-Z flange) and XZ (+Y flange)
  const xyBotCtx = ctxForEdge(makePlateDoc(), 'n1.bottom|n1.side0');
  const xzBotCtx = ctxForEdge(makePlateDoc({ plane: XZ_PLANE }), 'n1.bottom|n1.side0');
  const [xyBotLen, xyBotAng] = sheetFlangeCommand.handles!(xyBotCtx, defaults);
  const [xzBotLen, xzBotAng] = sheetFlangeCommand.handles!(xzBotCtx, defaults);

  near(xyBotLen.dir, [0, 0, -1], 1e-9, 'XY bottom flange points -Z');
  near(xzBotLen.dir, [0, 1, 0], 1e-9, 'XZ bottom flange points +Y');
  near(xyBotLen.at, tipFaceOf(xyBotCtx, defaults).centroid, 1e-9, 'xyBotLen.at == tip centroid');
  near(xzBotLen.at, tipFaceOf(xzBotCtx, defaults).centroid, 1e-9, 'xzBotLen.at == tip centroid');
  near(xzBotLen.at, rotX90(xyBotLen.at), 1e-9, 'xzBotLen.at covariance');
  near(xzBotLen.dir, rotX90(xyBotLen.dir), 1e-9, 'xzBotLen.dir covariance');
  near(xyBotAng.arc!.axis, [1, 0, 0], 1e-9, 'XY bottom arc axis flips for opposite skin');
  near(xzBotAng.arc!.axis, [1, 0, 0], 1e-9, 'XZ bottom arc axis');
  near(arcTip(xyBotAng, 90), [20, 0, -12], 1e-9, 'XY bottom arc sweeps into -Z');
  near(arcTip(xzBotAng, 90), [20, 12, 0], 1e-9, 'XZ bottom arc sweeps into +Y');
});

test('#1090: non-90° bend angles (45°, 120°), Length-to modes, positions, offsets, and oblique frames track exact flange geometry', () => {
  const xyCtx = ctxForEdge(makePlateDoc(), 'n1.side0|n1.top');
  const xzCtx = ctxForEdge(makePlateDoc({ plane: XZ_PLANE }), 'n1.side0|n1.top');
  const base = sheetFlangeCommand.defaults!(xyCtx);

  for (const angle of [45, 90, 120]) {
    for (const measure of ['outer', 'inner', 'tangent'] as const) {
      for (const position of ['material-inside', 'material-outside', 'bend-outside'] as const) {
        const v: Values = { ...base, angle, measure, position };
        const [xyLen, xyAng] = sheetFlangeCommand.handles!(xyCtx, v);
        const [xzLen, xzAng] = sheetFlangeCommand.handles!(xzCtx, v);

        const xyTip = tipFaceOf(xyCtx, v);
        const xzTip = tipFaceOf(xzCtx, v);
        const xyTipN = xyTip.exact!.kind === 'plane' ? xyTip.exact!.n : [];
        const xzTipN = xzTip.exact!.kind === 'plane' ? xzTip.exact!.n : [];

        const tag = `${angle}°/${measure}/${position}`;
        near(xyLen.at, xyTip.centroid, 1e-9, `XY ${tag} at`);
        near(xyLen.dir, xyTipN, 1e-9, `XY ${tag} dir`);
        near(xzLen.at, xzTip.centroid, 1e-9, `XZ ${tag} at`);
        near(xzLen.dir, xzTipN, 1e-9, `XZ ${tag} dir`);
        near(xzLen.at, rotX90(xyLen.at), 1e-9, `${tag} at covariance`);
        near(xzLen.dir, rotX90(xyLen.dir), 1e-9, `${tag} dir covariance`);

        // Angle arc end at `angle` aligns exactly with the flange leg direction `dir`.
        near(unit(sub(arcTip(xyAng, angle), xyAng.arc!.centre)), xyLen.dir, 1e-9, `XY ${tag} arcEnd aligns with dir`);
        near(unit(sub(arcTip(xzAng, angle), xzAng.arc!.centre)), xzLen.dir, 1e-9, `XZ ${tag} arcEnd aligns with dir`);
      }
    }
  }

  // Part-width offsets [5, 15] shift the hinge midpoint along the edge to match the tip centroid.
  const partWidthValues: Values = { ...base, angle: 60, o0: 5, o1: 15, relief: 'rectangular', rw: 1.5, rd: 1.5 };
  const [pwLen] = sheetFlangeCommand.handles!(xzCtx, partWidthValues);
  const pwTip = tipFaceOf(xzCtx, partWidthValues);
  near(pwLen.at, pwTip.centroid, 1e-9, 'part-width XZ at');
  near(pwLen.dir, pwTip.exact!.kind === 'plane' ? pwTip.exact!.n : [], 1e-9, 'part-width XZ dir');

  // Arbitrary oblique rotated + translated plate
  const oblCtx = ctxForEdge(makePlateDoc({ rotateY: 37, translate: [5, -7, 11] }), 'n1.side0|n1.top');
  const oblV: Values = { ...base, angle: 120 };
  const [oblLen, oblAng] = sheetFlangeCommand.handles!(oblCtx, oblV);
  const oblTip = tipFaceOf(oblCtx, oblV);
  near(oblLen.at, oblTip.centroid, 1e-9, 'oblique 120° at');
  near(oblLen.dir, oblTip.exact!.kind === 'plane' ? oblTip.exact!.n : [], 1e-9, 'oblique 120° dir');
  near(unit(sub(arcTip(oblAng, 120), oblAng.arc!.centre)), oblLen.dir, 1e-9, 'oblique 120° arcEnd');
});

test('#1090: native edge endpoint order cannot flip length direction or angle arc sign', () => {
  const ctx = ctxForEdge(makePlateDoc({ plane: XZ_PLANE }), 'n1.side0|n1.top');
  const defaults = sheetFlangeCommand.defaults!(ctx);
  const original = sheetFlangeCommand.handles!(ctx, defaults);

  const flippedBody = structuredClone(ctx.bodies[0]);
  const edge = flippedBody.mesh.edges[ctx.selection.edges[0].edge];
  [edge.a, edge.b] = [edge.b, edge.a];
  const flipped = sheetFlangeCommand.handles!({ ...ctx, bodies: [flippedBody] }, defaults);
  assert.deepEqual(flipped, original);
});

test('#1090: uncertain or unsupported frame evidence returns [] rather than falling back to world +Z', () => {
  const ctx = ctxForEdge(makePlateDoc({ plane: XZ_PLANE }), 'n1.side0|n1.top');
  const defaults = sheetFlangeCommand.defaults!(ctx);
  const edgeIdx = ctx.selection.edges[0].edge;

  // 1) Corner edge between two thickness faces (not a skin edge)
  const cornerCtx = ctxForEdge(makePlateDoc({ plane: XZ_PLANE }), 'n1.side0|n1.side1');
  assert.deepEqual(sheetFlangeCommand.handles!(cornerCtx, defaults), []);

  // 2) Mutated / incomplete native evidence
  const expectRejected = (label: string, mutate: (body: BodyResult) => void) => {
    const body = structuredClone(ctx.bodies[0]);
    mutate(body);
    assert.deepEqual(sheetFlangeCommand.handles!({ ...ctx, bodies: [body] }, defaults), [], `${label}: handles must be []`);
  };

  expectRejected('missing nativeJoint', b => { b.mesh.edges[edgeIdx].nativeJoint = undefined; });
  expectRejected('missing exact plane', b => { b.mesh.faces[b.mesh.edges[edgeIdx].faces[0]].exact = undefined; });
  expectRejected('facet face', b => { b.mesh.faces[b.mesh.edges[edgeIdx].faces[0]].facet = true; });
  expectRejected('non-unit exact normal', b => {
    const exact = b.mesh.faces[b.mesh.edges[edgeIdx].faces[1]].exact;
    assert.ok(exact?.kind === 'plane');
    exact.n = [0, -2, 0];
  });
  expectRejected('non-orthogonal incident planes', b => {
    const exact = b.mesh.faces[b.mesh.edges[edgeIdx].faces[1]].exact;
    assert.ok(exact?.kind === 'plane');
    exact.n = [0, -Math.SQRT1_2, -Math.SQRT1_2];
  });
  expectRejected('non-finite edge endpoint', b => { b.mesh.edges[edgeIdx].a[0] = NaN; });
  expectRejected('mismatched thickness has no opposite skin edge', b => { b.sheet!.thickness = 5; });

  // 3) Ambiguous square T x T strip where both incident faces are T wide (neither uniquely the skin)
  const squareStripCtx = ctxForEdge(makePlateDoc({ width: 40, depth: 1.5, thickness: 1.5 }), 'n1.side0|n1.top');
  assert.deepEqual(sheetFlangeCommand.handles!(squareStripCtx, defaults), []);

  // 4) Invalid angle / length / offsets values
  assert.deepEqual(sheetFlangeCommand.handles!(ctx, { ...defaults, angle: 0 }), []);
  assert.deepEqual(sheetFlangeCommand.handles!(ctx, { ...defaults, angle: 180 }), []);
  assert.deepEqual(sheetFlangeCommand.handles!(ctx, { ...defaults, angle: Number.NaN }), []);
  assert.deepEqual(sheetFlangeCommand.handles!(ctx, { ...defaults, length: 0 }), []);
  assert.deepEqual(sheetFlangeCommand.handles!(ctx, { ...defaults, o0: 25, o1: 20 }), []);
});

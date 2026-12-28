import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureCadFramesPlugin } from './_sibling-plugins.mjs';
await ensureCadFramesPlugin();
import {
  BarocssError,
  BrepError,
  CadPartError,
  evaluateCadPart,
  isKernelDiagnostic,
  kernelDiagnosticOf,
  sewSolid,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const planeSurface = z => ({
  kind: 'surface',
  id: `s_${z}`,
  degreeU: 1,
  degreeV: 1,
  knotsU: [0, 0, 1, 1],
  knotsV: [0, 0, 1, 1],
  controlPoints: [
    [[0, 0, z], [0, 10, z]],
    [[10, 0, z], [10, 10, z]],
  ],
  weights: [[1, 1], [1, 1]],
});

test('KernelDiagnostic type guard and extractor handle nested details, direct details, and reject non-finite bounds', () => {
  const diag = {
    diagnosticCode: 'RADIUS_EXCEEDS_FACE',
    entityIds: ['e1.side0|e1.top'],
    measured: 8,
    limit: 5,
    unit: 'mm',
    location: [1, 2, 3],
    recoveryHint: 'Use a smaller radius.',
  };
  assert.equal(isKernelDiagnostic(diag), true);
  assert.equal(isKernelDiagnostic({ diagnosticCode: '' }), false);
  assert.equal(isKernelDiagnostic({ diagnosticCode: 'X', measured: Number.NaN }), false);
  assert.equal(isKernelDiagnostic({ diagnosticCode: 'X', limit: Number.POSITIVE_INFINITY }), false);
  assert.equal(isKernelDiagnostic({ diagnosticCode: 'X', unit: 'inches' }), false);
  assert.equal(isKernelDiagnostic({ diagnosticCode: 'X', location: [1, 2] }), false);

  const brepErr = new BrepError('INPUT', 'detail', undefined, undefined, diag);
  assert.deepEqual(kernelDiagnosticOf(brepErr), diag);
  assert.equal(brepErr.message, 'B-rep: detail');

  const partErr = new CadPartError('PARAMETER', 'n2', '[RADIUS_EXCEEDS_FACE] too large', undefined, diag);
  assert.deepEqual(kernelDiagnosticOf(partErr), diag);
  assert.equal(partErr.code, 'RADIUS_EXCEEDS_FACE');
  assert.equal(partErr.message, 'n2: [RADIUS_EXCEEDS_FACE] too large');

  const direct = new BarocssError('PARAMETER', 'bad', 'evaluate', diag);
  assert.deepEqual(kernelDiagnosticOf(direct), diag);
  assert.equal(kernelDiagnosticOf(new CadPartError('INPUT', 'n0', 'plain')), undefined);
});

test('Shell refusals emit typed KernelDiagnostic details without changing message fingerprints', () => {
  // Upright box shell: wall exceeds half height -> SHELL_NO_HOLLOW
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'e1', kind: 'extrude', sketch: 's', height: 10 },
      { id: 'sh', kind: 'shell', target: 'e1', thickness: 6 },
    ])),
    e => {
      assert.ok(e instanceof CadPartError);
      assert.equal(e.message, 'sh: a wall of 6 mm leaves no hollow between the top and the bottom');
      const d = kernelDiagnosticOf(e);
      assert.equal(d?.diagnosticCode, 'SHELL_NO_HOLLOW');
      assert.equal(d?.measured, 6);
      assert.equal(d?.limit, 5);
      assert.equal(d?.unit, 'mm');
      return true;
    },
  );

  // Per-face box shell-walls -> SHELL_BOX_NO_CAVITY
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'e1', kind: 'extrude', sketch: 's', height: 10 },
      {
        id: 'sh',
        kind: 'shell-walls',
        target: 'e1',
        opening: 'e1.top',
        walls: { 'e1.bottom': 2, 'e1.side0': 6, 'e1.side1': 2, 'e1.side2': 6, 'e1.side3': 2 },
      },
    ])),
    e => {
      assert.ok(e instanceof CadPartError);
      assert.equal(e.message, 'sh: The wall thicknesses leave no cavity in this box.');
      const d = kernelDiagnosticOf(e);
      assert.equal(d?.diagnosticCode, 'SHELL_BOX_NO_CAVITY');
      assert.equal(d?.unit, 'mm');
      assert.ok((d?.entityIds?.length ?? 0) === 5);
      return true;
    },
  );

  // G2 fillet face shelled -> SHELL_FACE_KIND
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'e1', kind: 'extrude', sketch: 's', height: 20 },
      { id: 'f1', kind: 'fillet', target: 'e1', edges: ['e1.side0|e1.top'], radius: 4, section: { kind: 'g2', tension: 0.5 } },
      { id: 'sh', kind: 'shell', target: 'f1', thickness: 2, open: ['e1.top'] },
    ])),
    e => {
      assert.ok(e instanceof CadPartError);
      assert.equal(e.code, 'SHELL_FACE_KIND');
      assert.match(e.message, /^sh: shell: \[SHELL_FACE_KIND\] /);
      const d = kernelDiagnosticOf(e);
      assert.equal(d?.diagnosticCode, 'SHELL_FACE_KIND');
      assert.deepEqual(d?.entityIds, ['f1.face#1']);
      return true;
    },
  );
});

test('Draft angle and axis-crossing refusals emit structured bounds', () => {
  // Invalid angle 0 -> DRAFT_ANGLE_RANGE
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'e1', kind: 'extrude', sketch: 's', height: 10 },
      { id: 'd1', kind: 'draft', target: 'e1', faces: ['e1.side0'], angle: 0, pull: 'z' },
    ])),
    e => {
      assert.ok(e instanceof CadPartError);
      assert.equal(e.message, 'd1: angle must be a number of degrees, not 0, below 45 in size');
      const d = kernelDiagnosticOf(e);
      assert.equal(d?.diagnosticCode, 'DRAFT_ANGLE_RANGE');
      assert.equal(d?.measured, 0);
      assert.equal(d?.limit, 45);
      assert.equal(d?.unit, 'deg');
      assert.deepEqual(d?.entityIds, ['e1.side0']);
      return true;
    },
  );

  // Circular wall draft reaching cylinder axis -> DRAFT_CYLINDER_AXIS_CROSSING
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
      { id: 'e1', kind: 'extrude', sketch: 's', height: 20 },
      { id: 'd1', kind: 'draft', target: 'e1', faces: ['e1.side0#1', 'e1.side0#2'], angle: 30, pull: 'z' },
    ])),
    e => {
      assert.ok(e instanceof CadPartError);
      assert.equal(e.message, 'd1: B-rep: circular wall draft: the draft reaches or crosses the cylinder axis');
      const d = kernelDiagnosticOf(e);
      assert.equal(d?.diagnosticCode, 'DRAFT_CYLINDER_AXIS_CROSSING');
      assert.equal(d?.unit, 'deg');
      assert.ok(typeof d?.measured === 'number' && Math.abs(d.measured - 30) < 1e-3);
      assert.ok(typeof d?.limit === 'number' && d.limit > 14 && d.limit < 14.1);
      return true;
    },
  );
});

test('Sew unmatched edges emits SEW_UNMATCHED_EDGES diagnostic through sewSolid and evaluateCadPart', () => {
  assert.throws(
    () => sewSolid({ id: 'sew1', surfaces: [planeSurface(0), planeSurface(10)] }),
    e => {
      assert.equal(e.message, 'the surfaces do not close: 8 edges meet no other surface (surfaces 1, 2)');
      const d = kernelDiagnosticOf(e);
      assert.equal(d?.diagnosticCode, 'SEW_UNMATCHED_EDGES');
      assert.equal(d?.measured, 8);
      assert.equal(d?.limit, 0);
      assert.equal(d?.unit, 'count');
      assert.deepEqual(d?.entityIds, ['surface:1', 'surface:2']);
      assert.deepEqual(d?.context?.surfaceIndices, [1, 2]);
      return true;
    },
  );

  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'sew1', kind: 'sew', surfaces: [planeSurface(0), planeSurface(10)] },
    ])),
    e => {
      assert.ok(e instanceof CadPartError);
      assert.equal(e.message, 'sew1: the surfaces do not close: 8 edges meet no other surface (surfaces 1, 2)');
      const d = kernelDiagnosticOf(e);
      assert.equal(d?.diagnosticCode, 'SEW_UNMATCHED_EDGES');
      assert.equal(d?.measured, 8);
      assert.deepEqual(d?.context?.surfaceIndices, [1, 2]);
      return true;
    },
  );
});

test('Frame BUTT_ON_OPEN_SIDE emits structured joint indices and location', () => {
  assert.throws(
    () => evaluateCadPart(doc([
      {
        id: 'fr1',
        kind: 'frame',
        points: [[0, 0, 0], [400, 0, 0], [200, 0, 0], [200, 300, 0]],
        segments: [[0, 1], [2, 3]],
        section: { kind: 'round-tube', diameter: 40, wall: 3 },
        corners: { tee: 'butt' },
      },
    ])),
    e => {
      assert.ok(e instanceof CadPartError);
      assert.equal(e.code, 'BUTT_ON_OPEN_SIDE');
      assert.match(e.message, /^fr1: \[BUTT_ON_OPEN_SIDE\] point 2: member 1 meets member 0:/);
      const d = kernelDiagnosticOf(e);
      assert.equal(d?.diagnosticCode, 'BUTT_ON_OPEN_SIDE');
      assert.deepEqual(d?.entityIds, ['point:2', 'member:1', 'member:0']);
      assert.deepEqual(d?.location, [200, 0, 0]);
      assert.equal(d?.context?.pointIndex, 2);
      assert.equal(d?.context?.memberIndex, 1);
      assert.equal(d?.context?.throughMemberIndex, 0);
      return true;
    },
  );
});

test('Profile relief containment refusal emits PROFILE_RELIEF_OUTSIDE_CAP diagnostic', () => {
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'e1', kind: 'extrude', sketch: 's0', height: 10 },
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [15, 5], max: [25, 15] },
      { id: 'r1', kind: 'profile-relief', target: 'e1', faces: ['e1.top'], sketches: ['s1'], depth: 2, mode: 'emboss' },
    ])),
    e => {
      assert.ok(e instanceof CadPartError);
      assert.equal(e.message, 'r1: profile relief component leaves the selected cap or target material');
      const d = kernelDiagnosticOf(e);
      assert.equal(d?.diagnosticCode, 'PROFILE_RELIEF_OUTSIDE_CAP');
      assert.deepEqual(d?.entityIds, ['e1.top']);
      return true;
    },
  );
});

test('Fillet/chamfer refusals emit structured limits and propagate through @barocss/cad/api', () => {
  // FINISH_EDGES_LIMIT
  const edges = Array.from({ length: 513 }, (_, i) => `e1.side${i}|e1.top`);
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'e1', kind: 'extrude', sketch: 's', height: 5 },
      { id: 'f1', kind: 'fillet', target: 'e1', edges, radius: 1 },
    ])),
    e => {
      assert.ok(e instanceof CadPartError);
      assert.equal(e.code, 'FINISH_EDGES_LIMIT');
      const d = kernelDiagnosticOf(e);
      assert.equal(d?.diagnosticCode, 'FINISH_EDGES_LIMIT');
      assert.equal(d?.measured, 513);
      assert.equal(d?.limit, 512);
      assert.equal(d?.unit, 'count');
      return true;
    },
  );

  // RADIUS_EXCEEDS_FACE through evaluateCadPart
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'e1', kind: 'extrude', sketch: 's', height: 10 },
      { id: 'f1', kind: 'fillet', target: 'e1', edges: ['e1.side0|e1.top'], radius: 12 },
    ])),
    e => {
      assert.ok(e instanceof CadPartError);
      assert.equal(e.code, 'RADIUS_EXCEEDS_FACE');
      assert.match(e.message, /^f1: \[RADIUS_EXCEEDS_FACE\] edge e1\.side0\|e1\.top:/);
      const d = kernelDiagnosticOf(e);
      assert.equal(d?.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
      assert.deepEqual(d?.entityIds, ['e1.side0|e1.top']);
      assert.equal(d?.measured, 12);
      assert.equal(d?.limit, 10);
      assert.equal(d?.unit, 'mm');
      return true;
    },
  );

  // @barocss/cad/api facade propagates details.diagnostic
  const p = part('box').box({ w: 10, d: 10, h: 10 });
  assert.throws(
    () => p.fillet(b => b.edges().along('z'), { radius: 12 }),
    e => {
      assert.ok(e instanceof BarocssError);
      assert.equal(e.code, 'RADIUS_EXCEEDS_FACE');
      const d = kernelDiagnosticOf(e);
      assert.equal(d?.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
      assert.equal(d?.measured, 12);
      assert.equal(d?.limit, 10);
      assert.equal(d?.unit, 'mm');
      return true;
    },
  );
});

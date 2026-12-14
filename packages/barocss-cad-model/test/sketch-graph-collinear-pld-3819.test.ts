import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySketchGraphOps,
  createSketchGraph,
  type SketchGraphOp,
} from '../src/sketch/sketchGraphOps';

test('#3819 shared-vertex collinear emits only non-shared point-on-line equations (no 0-row Jacobian or over-constrained poisoning)', () => {
  // Exact reproduction from #3819:
  // p0=(0,0,fixed), p1=(20,0), p2=(40,5) (DOF = 4), ea=(p0->p1), eb=(p1->p2)
  const baseOps: SketchGraphOp[] = [
    { type: 'add_point', id: 'p0', x: 0, y: 0, fixed: true },
    { type: 'add_point', id: 'p1', x: 20, y: 0 },
    { type: 'add_point', id: 'p2', x: 40, y: 5 },
    { type: 'add_segment', id: 'ea', startVertexId: 'p0', endVertexId: 'p1', kind: 'line' },
    { type: 'add_segment', id: 'eb', startVertexId: 'p1', endVertexId: 'p2', kind: 'line' },
  ];
  const baseRes = applySketchGraphOps(createSketchGraph(), baseOps);
  assert.equal(baseRes.solved, true);
  assert.equal(baseRes.dof, 4);

  // Add collinear(ea, eb) where p1 is shared
  const colRes = applySketchGraphOps(baseRes.sketch, [
    { type: 'add_constraint', constraint: { id: 'c_col', kind: 'collinear', segmentAId: 'ea', segmentBId: 'eb' } },
  ]);
  assert.equal(colRes.appliedCount, 1);
  assert.equal(colRes.rolledBackCount, 0);
  assert.equal(colRes.solved, true);
  assert.equal(colRes.dof, 3, `expected DOF 4 -> 3 after shared-vertex collinear, got ${colRes.dof}`);
  assert.equal(colRes.stages.stage5IntentOk, true, `unexpected Stage 5 warnings: ${JSON.stringify(colRes.warnings)}`);
  assert.equal(
    colRes.warnings.some(w => w.code === 'OVERCONSTRAINED' || w.code === 'REDUNDANT_CONSTRAINT'),
    false,
    `shared-vertex collinear must not emit OVERCONSTRAINED/REDUNDANT_CONSTRAINT: ${JSON.stringify(colRes.warnings)}`,
  );

  // Verify p0, p1, p2 are collinear
  const vById1 = new Map(colRes.sketch.vertices.map(v => [v.id, v]));
  const a0 = vById1.get('p0')!;
  const a1 = vById1.get('p1')!;
  const a2 = vById1.get('p2')!;
  const cross1 = Math.abs((a1.x - a0.x) * (a2.y - a0.y) - (a1.y - a0.y) * (a2.x - a0.x));
  assert.ok(cross1 < 1e-4, `expected p0,p1,p2 collinear, cross=${cross1}`);

  // Subsequent driving dimension length(eb, 25) MUST succeed (previously rolled back as OVER_DEFINED_SUGGESTED_DRIVEN!)
  const lenRes = applySketchGraphOps(colRes.sketch, [
    { type: 'add_constraint', constraint: { id: 'c_len', kind: 'length', segmentId: 'eb', value: 25 } },
  ]);
  assert.equal(lenRes.appliedCount, 1, `length(eb, 25) was rolled back: ${JSON.stringify(lenRes.opResults)}`);
  assert.equal(lenRes.rolledBackCount, 0);
  assert.equal(lenRes.overDefineProposals.length, 0);
  assert.equal(lenRes.solved, true);
  assert.equal(lenRes.dof, 2);
  assert.equal(lenRes.stages.stage5IntentOk, true);

  const vById2 = new Map(lenRes.sketch.vertices.map(v => [v.id, v]));
  const b0 = vById2.get('p0')!;
  const b1 = vById2.get('p1')!;
  const b2 = vById2.get('p2')!;
  const ebLen = Math.hypot(b2.x - b1.x, b2.y - b1.y);
  const cross2 = Math.abs((b1.x - b0.x) * (b2.y - b0.y) - (b1.y - b0.y) * (b2.x - b0.x));
  assert.ok(Math.abs(ebLen - 25) < 1e-4, `expected eb length 25, got ${ebLen}`);
  assert.ok(cross2 < 1e-4, `expected collinearity preserved after length dim, cross=${cross2}`);

  // Also test reversed shared-endpoint orientation: eb=(p2->p1) sharing endVertexId
  const revRes = applySketchGraphOps(createSketchGraph(), [
    { type: 'add_point', id: 'p0', x: 0, y: 0, fixed: true },
    { type: 'add_point', id: 'p1', x: 20, y: 0 },
    { type: 'add_point', id: 'p2', x: 40, y: -6 },
    { type: 'add_segment', id: 'ea', startVertexId: 'p0', endVertexId: 'p1', kind: 'line' },
    { type: 'add_segment', id: 'eb', startVertexId: 'p2', endVertexId: 'p1', kind: 'line' },
    { type: 'add_constraint', constraint: { id: 'c_col_rev', kind: 'collinear', segmentAId: 'ea', segmentBId: 'eb' } },
    { type: 'add_constraint', constraint: { id: 'c_len_rev', kind: 'length', segmentId: 'eb', value: 30 } },
  ]);
  assert.equal(revRes.appliedCount, 7);
  assert.equal(revRes.rolledBackCount, 0);
  assert.equal(revRes.solved, true);
  assert.equal(revRes.dof, 2);

  // Two distinct segments sharing BOTH endpoints (reversed duplicate): 0 equations, no false over-constrained status
  const bothSharedRes = applySketchGraphOps(createSketchGraph(), [
    { type: 'add_point', id: 'p0', x: 0, y: 0, fixed: true },
    { type: 'add_point', id: 'p1', x: 20, y: 0 },
    { type: 'add_segment', id: 'ea', startVertexId: 'p0', endVertexId: 'p1', kind: 'line' },
    { type: 'add_segment', id: 'eb', startVertexId: 'p1', endVertexId: 'p0', kind: 'line' },
    { type: 'add_constraint', constraint: { id: 'c_col_dup', kind: 'collinear', segmentAId: 'ea', segmentBId: 'eb' } },
  ]);
  assert.equal(bothSharedRes.solved, true);
  assert.equal(bothSharedRes.dof, 2);
  assert.equal(
    bothSharedRes.warnings.some(w => w.code === 'OVERCONSTRAINED' || w.code === 'REDUNDANT_CONSTRAINT'),
    false,
    `both-shared collinear must not emit OVERCONSTRAINED/REDUNDANT_CONSTRAINT: ${JSON.stringify(bothSharedRes.warnings)}`,
  );

  // Disjoint segments still remove 2 DOFs (both endpoints of eb constrained onto ea)
  const disjointRes = applySketchGraphOps(createSketchGraph(), [
    { type: 'add_point', id: 'p0', x: 0, y: 0, fixed: true },
    { type: 'add_point', id: 'p1', x: 20, y: 0, fixed: true },
    { type: 'add_point', id: 'p2', x: 30, y: 5 },
    { type: 'add_point', id: 'p3', x: 50, y: -4 },
    { type: 'add_segment', id: 'ea', startVertexId: 'p0', endVertexId: 'p1', kind: 'line' },
    { type: 'add_segment', id: 'eb', startVertexId: 'p2', endVertexId: 'p3', kind: 'line' },
    { type: 'add_constraint', constraint: { id: 'c_col_disj', kind: 'collinear', segmentAId: 'ea', segmentBId: 'eb' } },
  ]);
  assert.equal(disjointRes.solved, true);
  assert.equal(disjointRes.dof, 2);
  const dv = new Map(disjointRes.sketch.vertices.map(v => [v.id, v]));
  assert.ok(Math.abs(dv.get('p2')!.y) < 1e-4 && Math.abs(dv.get('p3')!.y) < 1e-4);
});

test('#3819 point_line_distance converges cleanly when constrained point starts directly on target line (horizontal, tilted, biased, free-line)', () => {
  // 1. Exact reproduction from #3819: horizontal fixed line y=0, free vertex p=(20, 0) on line, distance = 15
  const horizRes = applySketchGraphOps(createSketchGraph(), [
    { type: 'add_point', id: 'l0', x: 0, y: 0, fixed: true },
    { type: 'add_point', id: 'l1', x: 40, y: 0, fixed: true },
    { type: 'add_point', id: 'p', x: 20, y: 0 },
    { type: 'add_segment', id: 'base_line', startVertexId: 'l0', endVertexId: 'l1', kind: 'line' },
    {
      type: 'add_constraint',
      constraint: { id: 'c_pld', kind: 'point_line_distance', vertexId: 'p', segmentId: 'base_line', value: 15 },
    },
  ]);
  assert.equal(horizRes.appliedCount, 5, `point_line_distance failed: ${JSON.stringify(horizRes.opResults)}`);
  assert.equal(horizRes.rolledBackCount, 0);
  assert.equal(horizRes.solved, true);
  assert.equal(horizRes.dof, 1);
  assert.equal(horizRes.stages.stage5IntentOk, true);
  const pSolved = horizRes.sketch.vertices.find(v => v.id === 'p')!;
  assert.ok(Math.abs(Math.abs(pSolved.y) - 15) < 1e-4, `expected |p.y| === 15, got ${pSolved.y}`);

  // 2. Tilted 37-degree line (dx=40, dy=30, len=50) with point directly at midpoint (30, 20)
  const tiltedRes = applySketchGraphOps(createSketchGraph(), [
    { type: 'add_point', id: 't0', x: 10, y: 5, fixed: true },
    { type: 'add_point', id: 't1', x: 50, y: 35, fixed: true },
    { type: 'add_point', id: 'tp', x: 30, y: 20 },
    { type: 'add_segment', id: 'tilted', startVertexId: 't0', endVertexId: 't1', kind: 'line' },
    {
      type: 'add_constraint',
      constraint: { id: 'c_pld_tilt', kind: 'point_line_distance', vertexId: 'tp', segmentId: 'tilted', value: 12 },
    },
  ]);
  assert.equal(tiltedRes.appliedCount, 5);
  assert.equal(tiltedRes.rolledBackCount, 0);
  assert.equal(tiltedRes.solved, true);
  assert.equal(tiltedRes.dof, 1);
  const tp = tiltedRes.sketch.vertices.find(v => v.id === 'tp')!;
  // Signed perpendicular distance to (10,5)->(50,35): |-(30/50)*(x-10) + (40/50)*(y-5)|
  const perpDist = Math.abs(-0.6 * (tp.x - 10) + 0.8 * (tp.y - 5));
  assert.ok(Math.abs(perpDist - 12) < 1e-4, `expected perpDist === 12, got ${perpDist}`);

  // 3. Slight negative-side bias (-1e-8) preserves negative side
  const negBiasRes = applySketchGraphOps(createSketchGraph(), [
    { type: 'add_point', id: 'l0', x: 0, y: 0, fixed: true },
    { type: 'add_point', id: 'l1', x: 40, y: 0, fixed: true },
    { type: 'add_point', id: 'p', x: 20, y: -1e-8 },
    { type: 'add_segment', id: 'base_line', startVertexId: 'l0', endVertexId: 'l1', kind: 'line' },
    {
      type: 'add_constraint',
      constraint: { id: 'c_pld_neg', kind: 'point_line_distance', vertexId: 'p', segmentId: 'base_line', value: 15 },
    },
  ]);
  assert.equal(negBiasRes.solved, true);
  const pNeg = negBiasRes.sketch.vertices.find(v => v.id === 'p')!;
  assert.ok(Math.abs(pNeg.y - (-15)) < 1e-4, `expected p.y === -15, got ${pNeg.y}`);

  // 4. Fixed point on a free horizontal line -> line shifts by exact 10 mm
  const freeLineRes = applySketchGraphOps(createSketchGraph(), [
    { type: 'add_point', id: 'l0', x: 0, y: 0 },
    { type: 'add_point', id: 'l1', x: 40, y: 0 },
    { type: 'add_point', id: 'p', x: 20, y: 0, fixed: true },
    { type: 'add_segment', id: 'free_line', startVertexId: 'l0', endVertexId: 'l1', kind: 'line' },
    { type: 'add_constraint', constraint: { id: 'c_h', kind: 'horizontal', segmentId: 'free_line' } },
    {
      type: 'add_constraint',
      constraint: { id: 'c_pld_free', kind: 'point_line_distance', vertexId: 'p', segmentId: 'free_line', value: 10 },
    },
  ]);
  assert.equal(freeLineRes.appliedCount, 6);
  assert.equal(freeLineRes.rolledBackCount, 0);
  assert.equal(freeLineRes.solved, true);
  const fl0 = freeLineRes.sketch.vertices.find(v => v.id === 'l0')!;
  const fl1 = freeLineRes.sketch.vertices.find(v => v.id === 'l1')!;
  assert.ok(Math.abs(Math.abs(fl0.y) - 10) < 1e-4 && Math.abs(fl0.y - fl1.y) < 1e-4);
});

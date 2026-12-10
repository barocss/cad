import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { visibleTriangleFills, type FillTriangle, type FillWorkLimits } from '../src/fill-visibility.js';

// Static wire outcomes from the c2a88a reference algorithm with500k/250k capacity.
// External50970 separately checked exact live old/new JS values. No evidence file is loaded here.
const blue = '#dbeafe', red = '#ff0000';
const triangle = (z = 0, color: string | undefined = blue): FillTriangle => ({ points: [[-1, -1, z], [1, -1, z], [0, 1, z]], ...(color === undefined ? {} : { color }) });
const plain = (z: number): FillTriangle => ({ points: [[-1, -1, z], [1, -1, z], [0, 1, z]] });
interface Control { id: string; input: FillTriangle[]; limits?: Partial<FillWorkLimits>; error?: string }
const lateDepthOverflow: FillTriangle = { points: [[0, 0, 0], [1, 0, 0], [0, 1e-320, 1]], color: blue };
const controls: Control[] = [
  { id: 'one-defined-color', input: [triangle()] },
  { id: 'overlap-same-color-in-order', input: [triangle(), triangle(1), triangle(-1)] },
  { id: 'normalized-mixed-hex-case', input: [triangle(0, '#DbEaFe'), triangle(1, '#DBEAFE')] },
  { id: 'disabled-target-still-validated', input: [triangle(), { ...triangle(1), target: false }] },
  { id: 'all-disabled-no-index-work', input: [{ ...triangle(), target: false }, { ...triangle(1), target: false }], limits: { indexVisits: 1 } },
  { id: 'mixed-colors-use-fallback', input: [triangle(), triangle(1, red)] },
  { id: 'unselected-foreground-opaque', input: [triangle(), plain(1)] },
  { id: 'unselected-background', input: [triangle(), plain(-1)] },
  { id: 'disabled-different-color-remains-opaque', input: [triangle(), { ...triangle(1, red), target: false }] },
  { id: 'empty', input: [] },
  { id: 'reversed-winding', input: [{ points: [[-1, -1, 0], [0, 1, 0], [1, -1, 0]], color: blue }] },
  { id: 'edge-on-triangle', input: [{ points: [[0, 0, 0], [0, 0, 1], [0, 1, 0]], color: blue }] },
  { id: 'near-zero-world-area', input: [{ points: [[0, 0, 0], [1e-150, 0, 0], [0, 1e-150, 0]], color: blue }] },
  { id: 'tiny-depth-precision-refusal', input: [{ points: [[0, 0, 0], [1e-320, 0, 0], [0, 1e-320, 0]], color: blue }], error: 'NUMERIC' },
  { id: 'large-translated-coordinates', input: [{ points: [[1e150, 1e150, 0], [1e150 + 1e140, 1e150, 0], [1e150, 1e150 + 1e140, 0]], color: blue }] },
  { id: 'large-extent-overflow-refusal', input: [{ points: [[1e308, 0, 0], [-1e308, 0, 0], [0, 1e308, 0]], color: blue }], error: 'NUMERIC' },
  { id: 'same-color-candidate-budget-unused', input: Array.from({ length: 6 }, () => triangle()), limits: { candidateVisits: 1 } },
  { id: 'same-color-index-budget-still-enforced', input: [triangle(), triangle(1)], limits: { indexVisits: 1 }, error: 'BUDGET' },
  { id: 'triangle-budget', input: [triangle(), triangle(1)], limits: { triangles: 1 }, error: 'BUDGET' },
  { id: 'vertex-budget', input: [triangle()], limits: { vertices: 1 }, error: 'BUDGET' },
  { id: 'output-budget', input: [triangle(), triangle(1)], limits: { fragments: 1 }, error: 'BUDGET' },
  { id: 'invalid-work-limit', input: [triangle()], limits: { fragments: 0 }, error: 'INPUT' },
  { id: 'invalid-color', input: [triangle(0, 'url(bad)')], error: 'INPUT' },
  { id: 'nonfinite-point', input: [{ points: [[0, 0, 0], [1, 0, NaN], [0, 1, 0]], color: blue }], error: 'INPUT' },
  { id: 'late-normalization-error-before-output-budget', input: [triangle(), triangle(1), lateDepthOverflow], limits: { fragments: 1 }, error: 'NUMERIC' },
  { id: 'inactive-late-depth-error-is-not-dropped', input: [triangle(), { ...lateDepthOverflow, target: false }], error: 'NUMERIC' },
];

const expectedOutcomes: Record<string, unknown> = {
  "one-defined-color": {"value":{"fills":[{"color":"#dbeafe","polygons":[[[-1,-1],[1,-1],[0,1]]]}],"triangleCount":1,"polygonCount":1}},
  "overlap-same-color-in-order": {"value":{"fills":[{"color":"#dbeafe","polygons":[[[-1,-1],[1,-1],[0,1]],[[-1,-1],[1,-1],[0,1]],[[-1,-1],[1,-1],[0,1]]]}],"triangleCount":3,"polygonCount":3}},
  "normalized-mixed-hex-case": {"value":{"fills":[{"color":"#dbeafe","polygons":[[[-1,-1],[1,-1],[0,1]],[[-1,-1],[1,-1],[0,1]]]}],"triangleCount":2,"polygonCount":2}},
  "disabled-target-still-validated": {"value":{"fills":[{"color":"#dbeafe","polygons":[[[-1,-1],[1,-1],[0,1]]]}],"triangleCount":2,"polygonCount":1}},
  "all-disabled-no-index-work": {"value":{"fills":[],"triangleCount":2,"polygonCount":0}},
  "mixed-colors-use-fallback": {"value":{"fills":[{"color":"#ff0000","polygons":[[[-1,-1],[1,-1],[0,1]]]}],"triangleCount":2,"polygonCount":1}},
  "unselected-foreground-opaque": {"value":{"fills":[],"triangleCount":2,"polygonCount":0}},
  "unselected-background": {"value":{"fills":[{"color":"#dbeafe","polygons":[[[-1,-1],[1,-1],[0,1]]]}],"triangleCount":2,"polygonCount":1}},
  "disabled-different-color-remains-opaque": {"value":{"fills":[],"triangleCount":2,"polygonCount":0}},
  "empty": {"value":{"fills":[],"triangleCount":0,"polygonCount":0}},
  "reversed-winding": {"value":{"fills":[{"color":"#dbeafe","polygons":[[[-1,-1],[1,-1],[0,1]]]}],"triangleCount":1,"polygonCount":1}},
  "edge-on-triangle": {"value":{"fills":[],"triangleCount":0,"polygonCount":0}},
  "near-zero-world-area": {"value":{"fills":[{"color":"#dbeafe","polygons":[[[0,0],[1e-150,0],[0,1e-150]]]}],"triangleCount":1,"polygonCount":1}},
  "tiny-depth-precision-refusal": {"error":{"name":"FillVisibilityError","code":"NUMERIC","message":"Fill visibility: projected depth precision is not representable."}},
  "large-translated-coordinates": {"value":{"fills":[{"color":"#dbeafe","polygons":[[[1e+150,1e+150],[1.0000000000999999e+150,1e+150],[1e+150,1.0000000000999999e+150]]]}],"triangleCount":1,"polygonCount":1}},
  "large-extent-overflow-refusal": {"error":{"name":"FillVisibilityError","code":"NUMERIC","message":"Fill visibility: projected coordinate extent overflowed."}},
  "same-color-candidate-budget-unused": {"value":{"fills":[{"color":"#dbeafe","polygons":[[[-1,-1],[1,-1],[0,1]],[[-1,-1],[1,-1],[0,1]],[[-1,-1],[1,-1],[0,1]],[[-1,-1],[1,-1],[0,1]],[[-1,-1],[1,-1],[0,1]],[[-1,-1],[1,-1],[0,1]]]}],"triangleCount":6,"polygonCount":6}},
  "same-color-index-budget-still-enforced": {"error":{"name":"FillVisibilityError","code":"BUDGET","message":"Fill visibility: color-grid index visit budget exceeded."}},
  "triangle-budget": {"error":{"name":"FillVisibilityError","code":"BUDGET","message":"Fill visibility: triangle budget exceeded."}},
  "vertex-budget": {"error":{"name":"FillVisibilityError","code":"BUDGET","message":"Fill visibility: polygon vertex work budget exceeded."}},
  "output-budget": {"error":{"name":"FillVisibilityError","code":"BUDGET","message":"Fill visibility: output polygon budget exceeded."}},
  "invalid-work-limit": {"error":{"name":"FillVisibilityError","code":"INPUT","message":"Fill visibility: invalid fragments work limit."}},
  "invalid-color": {"error":{"name":"FillVisibilityError","code":"INPUT","message":"Fill visibility: colors must be opaque #rrggbb values."}},
  "nonfinite-point": {"error":{"name":"FillVisibilityError","code":"INPUT","message":"Fill visibility: finite projected XYZ triangle vertices are required."}},
  "late-normalization-error-before-output-budget": {"error":{"name":"FillVisibilityError","code":"NUMERIC","message":"Fill visibility: a projected triangle depth plane is not representable."}},
  "inactive-late-depth-error-is-not-dropped": {"error":{"name":"FillVisibilityError","code":"NUMERIC","message":"Fill visibility: a projected triangle depth plane is not representable."}},
};

for (const control of controls) test(`single-color fill contract: ${control.id}`, () => {
  const before = structuredClone(control.input);
  let outcome: unknown;
  try { outcome = { value: visibleTriangleFills(control.input, control.limits) }; }
  catch (error) { outcome = { error: { name: (error as Error).name, code: 'code' in (error as object) ? (error as { code: string }).code : undefined, message: (error as Error).message } }; }
  // This golden is a JSON wire contract; it normalizes signed zero without rounding coordinates.
  assert.deepEqual(JSON.parse(JSON.stringify(outcome)), expectedOutcomes[control.id]);
  assert.deepEqual(control.input, before, 'selected, inactive and unselected inputs remain unchanged');
});

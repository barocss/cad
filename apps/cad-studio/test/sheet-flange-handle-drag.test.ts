import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '@barocss/cad-model/app/commands';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import type { StudioDoc } from '@barocss/cad-model/doc/types';
import { add, scale, sub, unit, type Vec3 } from '@barocss/cad-model/engine/vec3';
import { dragAlong, handleLayout, type FeatureHandle, type Projector } from '../src/viewport/gizmo';
import { beginWorldAngleDrag, worldAngleDragValue } from '../src/viewport/localTurnDrag';

function makeOrthoProjector(): Projector {
  // Isometric-like orthographic camera looking along (-1, 1, -1)/sqrt(3)
  const forward = unit([-1, 1, -1]);
  const right = unit([1, 1, 0]);
  const up = unit([-1, 1, 2]);
  const pxPerMm = 6;
  return {
    forward,
    size: 14,
    project(p: Vec3): [number, number] {
      const rx = p[0] * right[0] + p[1] * right[1] + p[2] * right[2];
      const ry = p[0] * up[0] + p[1] * up[1] + p[2] * up[2];
      return [720 + rx * pxPerMm, 450 - ry * pxPerMm];
    },
  };
}

function makeXzSheetDoc(): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'sketch',
        id: 'n0',
        profile: 'rectangle',
        min: [0, 0],
        max: [40, 30],
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      },
      { kind: 'sheet-base', id: 'n1', sketch: 0, thickness: 1.5, bendRadius: 1.5, kFactor: 0.5 },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };
}

test('#1090: XZ rotated Flange length arrow and world-plane angle arc drag with correct sign and ownership', () => {
  const doc = makeXzSheetDoc();
  const res = evaluateDoc(doc, 0);
  assert.ok(res.ok && res.bodies.length === 1);
  const edgeIndex = res.bodies[0].mesh.edges.findIndex(e => e.names.includes('n1.side0|n1.top'));
  assert.ok(edgeIndex >= 0);

  const flange = commands.find(c => c.id === 'sheet-flange')!;
  const ctx: Ctx = { doc, bodies: res.bodies, selection: { faces: [], edges: [{ body: 0, edge: edgeIndex }], bodies: [] } };
  const defaults = flange.defaults!(ctx);
  const specs = flange.handles!(ctx, defaults);
  assert.equal(specs.length, 2);

  const [lenSpec, angSpec] = specs;
  const P = makeOrthoProjector();

  // 1) Length drag along projected -Y axis increases length by +5 mm; opposite direction decreases by -5 mm.
  const lenHandle: FeatureHandle = {
    id: 'length',
    at: lenSpec.at,
    dir: lenSpec.dir,
    label: 'Length',
    value: 20,
    toValue: (start, mm) => Math.max(0.1, Math.round(start + mm)),
    format: v => `${v} mm`,
    onDrag: () => {},
  };
  const lenLayout = handleLayout(lenHandle, P);
  const movedPlus5 = P.project(add(lenSpec.at, scale(lenSpec.dir, 5)));
  const movedMinus5 = P.project(add(lenSpec.at, scale(lenSpec.dir, -5)));
  assert.ok(Math.abs(dragAlong(lenLayout.from, movedPlus5, lenSpec.at, lenSpec.dir, P) - 5) < 1e-6);
  assert.ok(Math.abs(dragAlong(lenLayout.from, movedMinus5, lenSpec.at, lenSpec.dir, P) - (-5)) < 1e-6);

  // 2) World-plane angle arc drag preserves ownership across live angle changes and signs folds positively.
  assert.ok(angSpec.arc?.worldPlane);
  const session = ctx;
  const makeAngleHandle = (angle: number): FeatureHandle => {
    const s = flange.handles!(ctx, { ...defaults, angle })[1];
    return {
      id: 'angle',
      at: s.at,
      dir: s.dir,
      label: 'Angle',
      value: angle,
      arc: s.arc,
      owner: flange,
      scalarDragSession: session,
      toValue: (start, deg) => Math.min(179, Math.max(1, Math.round((start + deg) / 5) * 5)),
      format: v => `${v}°`,
      onDrag: () => {},
    };
  };

  const h90 = makeAngleHandle(90);
  const r90: Vec3 = [0, -1, 0];
  const drag = beginWorldAngleDrag(h90, 'frame-0', r90);
  assert.ok(drag, 'worldPlane angle handle must initialize WorldAngleDrag');

  // Fold flange from 90° toward 120° (+Z over the upright XZ plate): must produce 120°.
  const r120 = unit([0, -Math.sin(120 * Math.PI / 180), -Math.cos(120 * Math.PI / 180)]);
  const next120 = worldAngleDragValue(drag, makeAngleHandle(90), 'frame-0', r120);
  assert.equal(next120, 120);

  // Ownership must survive updating the active command to 120° (arc centre/axis/from stay fixed).
  const r60 = unit([0, -Math.sin(60 * Math.PI / 180), -Math.cos(60 * Math.PI / 180)]);
  const next60 = worldAngleDragValue(drag, makeAngleHandle(120), 'frame-0', r60);
  assert.equal(next60, 60);

  // Non-90° length handle at 45° tracks the rotated 45° flange leg direction.
  const specs45 = flange.handles!(ctx, { ...defaults, angle: 45 });
  const lenLayout45 = handleLayout({ ...lenHandle, at: specs45[0].at, dir: specs45[0].dir }, P);
  const tip45Screen = P.project(add(specs45[0].at, scale(specs45[0].dir, 0.62 * P.size)));
  assert.ok(Math.hypot(lenLayout45.to[0] - tip45Screen[0], lenLayout45.to[1] - tip45Screen[1]) < 1e-6);

  // Arc end point at 45° aligns with the 45° flange direction.
  const angLayout45 = handleLayout(makeAngleHandle(45), P);
  const expectedArcEnd45 = P.project(add(specs45[1].arc!.centre, scale(specs45[0].dir, 12)));
  assert.ok(Math.hypot(angLayout45.to[0] - expectedArcEnd45[0], angLayout45.to[1] - expectedArcEnd45[1]) < 1e-6);
});

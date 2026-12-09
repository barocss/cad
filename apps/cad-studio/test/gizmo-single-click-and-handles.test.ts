import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { commands, type Ctx } from '@barocss/cad-model/app/commands';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { rectanglePart } from '@barocss/cad-model/engine/doc';
import { HandleValueBox } from '../src/viewport/HandleValueBox';

const studioRoot = resolve(import.meta.dirname, '..');
const cmd = (id: string) => {
  const found = commands.find(c => c.id === id);
  assert.ok(found, `Command ${id} must exist`);
  return found;
};

test('#1072: single-click HandleValueBox wires focus flag and preserves owner across idle->editing transition', () => {
  const pointerSrc = readFileSync(resolve(studioRoot, 'src/viewport/viewportPointerInput.ts'), 'utf8');
  const viewportSrc = readFileSync(resolve(studioRoot, 'src/viewport/Viewport.tsx'), 'utf8');
  assert.match(pointerSrc, /valueBox\.current = \{ id: hd\.id, owner: hd\.owner, focus: !d\.moved \}/);
  assert.match(viewportSrc, /sameOwner = \(hd: FeatureHandle\)/);
  assert.match(viewportSrc, /autoFocus=\{!!vb\?\.focus\}/);

  const html = renderToStaticMarkup(createElement(HandleValueBox, {
    label: 'Distance',
    value: 20,
    unit: 'mm',
    at: [300, 240],
    width: 1000,
    height: 800,
    autoFocus: true,
    onType: () => {},
  }));
  assert.match(html, /aria-label="Distance value"/);
  assert.match(html, /value="20"/);
});

test('#1072: draft, hollow, pipe, and text-relief expose valid viewport handles', () => {
  const doc = rectanglePart(40, 24, 12);
  const res = evaluateDoc(doc, 0);
  assert.ok(res.ok && res.bodies.length === 1);
  const body = res.bodies[0];

  // Hollow (wall thickness + drain hole diameter)
  const hollowCtx: Ctx = { doc, bodies: res.bodies, selection: { faces: [], edges: [], bodies: [0] } };
  const hollowHandles = cmd('hollow').handles?.(hollowCtx, cmd('hollow').defaults!(hollowCtx)) ?? [];
  assert.deepEqual(hollowHandles.map(h => h.key), ['t', 'drain']);
  assert.deepEqual(hollowHandles[0].dir, [0, 0, -1]);

  // Draft on a side face
  const sideIdx = body.mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[2]) < 1e-6);
  assert.ok(sideIdx >= 0, 'expected a vertical side face');
  const draftCtx: Ctx = { doc, bodies: res.bodies, selection: { faces: [{ body: 0, face: sideIdx }], edges: [], bodies: [] } };
  const draftHandles = cmd('draft').handles?.(draftCtx, cmd('draft').defaults!(draftCtx)) ?? [];
  assert.equal(draftHandles.length, 1);
  assert.equal(draftHandles[0].key, 'deg');
  assert.equal(draftHandles[0].unit, '°');

  // Text relief on top face (+Z)
  const topIdx = body.mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[2] - 1) < 1e-6);
  assert.ok(topIdx >= 0, 'expected a +Z top face');
  const reliefCtx: Ctx = { doc, bodies: res.bodies, selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [] } };
  const reliefDefaults = cmd('text-relief').defaults!(reliefCtx);
  const reliefHandles = cmd('text-relief').handles?.(reliefCtx, reliefDefaults) ?? [];
  assert.equal(reliefHandles.length, 1);
  assert.equal(reliefHandles[0].key, 'depth');
  assert.deepEqual(reliefHandles[0].dir, [0, 0, 1]);
  const engraveHandles = cmd('text-relief').handles?.(reliefCtx, { ...reliefDefaults, mode: 'engrave' }) ?? [];
  assert.deepEqual(engraveHandles[0].dir, [0, 0, -1]);

  // Pipe on a finished sketch
  const sketchDoc = {
    ...doc,
    nodes: [doc.nodes[0]],
    outputs: {},
  };
  const pipeCtx: Ctx = { doc: sketchDoc, bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [0] } };
  const pipeHandles = cmd('pipe').handles?.(pipeCtx, cmd('pipe').defaults!(pipeCtx)) ?? [];
  assert.equal(pipeHandles.length, 2);
  assert.deepEqual(pipeHandles.map(h => h.key), ['h', 'bend']);
});

test('#1072: sheet-flange and thicken expose handles for flange length/angle and wall thickness', () => {
  const sheetDoc = {
    format: 'barocss-cad-model' as const,
    schema: 3 as const,
    units: 'mm' as const,
    parameters: {},
    nodes: [
      { kind: 'sketch' as const, id: 'n0', profile: 'rectangle' as const, min: [0, 0] as [number, number], max: [40, 30] as [number, number] },
      { kind: 'sheet-base' as const, id: 'n1', sketch: 0, thickness: 1.5, bendRadius: 1.5, kFactor: 0.5 },
    ],
    outputs: { b1: { node: 1, side: 'solid' as const } },
    nextId: 2,
  };
  const sheetRes = evaluateDoc(sheetDoc, 0);
  assert.ok(sheetRes.ok && sheetRes.bodies.length === 1);
  const straightEdgeIdx = sheetRes.bodies[0].mesh.edges.findIndex(e => e.straight && !!e.a && !!e.b);
  assert.ok(straightEdgeIdx >= 0, 'expected straight sheet edge');
  const flangeCtx: Ctx = { doc: sheetDoc, bodies: sheetRes.bodies, selection: { faces: [], edges: [{ body: 0, edge: straightEdgeIdx }], bodies: [] } };
  const flangeHandles = cmd('sheet-flange').handles?.(flangeCtx, cmd('sheet-flange').defaults!(flangeCtx)) ?? [];
  assert.equal(flangeHandles.length, 2);
  assert.deepEqual(flangeHandles.map(h => h.key), ['length', 'angle']);
  assert.ok(flangeHandles[1].arc, 'angle handle should be an arc handle');

  // Thicken with an explicit surface snapshot
  const thickenCtx: Ctx = {
    doc: sheetDoc,
    bodies: [],
    selection: { faces: [], edges: [], bodies: [] },
    thickenSnapshot: {
      name: 'Patch 1',
      surface: {
        degreeU: 1,
        degreeV: 1,
        knotsU: [0, 0, 1, 1],
        knotsV: [0, 0, 1, 1],
        controlPoints: [
          [[0, 0, 0], [0, 20, 0]],
          [[20, 0, 0], [20, 20, 0]],
        ],
        weights: [[1, 1], [1, 1]],
      },
    },
  };
  const thickenHandles = cmd('thicken').handles?.(thickenCtx, cmd('thicken').defaults!(thickenCtx)) ?? [];
  assert.equal(thickenHandles.length, 1);
  assert.equal(thickenHandles[0].key, 't');
  assert.equal(thickenHandles[0].dir[2], 1);
  const revHandles = cmd('thicken').handles?.(thickenCtx, { ...cmd('thicken').defaults!(thickenCtx), side: 'reverse' }) ?? [];
  assert.equal(revHandles[0].dir[2], -1);
});

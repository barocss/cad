import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  checkBrep, curveDomain, evaluateCadPart, evaluateCurve, loadCadPart, saveCadPart,
} from '../dist/index.js';

import { invertOn, normalOn, sheetOf } from '../dist/blend/rolling-ball.js';

test('the oblique step foot crosses the tangent R4 upper round between R5 and R8', () => {
  const fixture = new URL('../conformance/r10/overflow-step-concave-fillet.json', import.meta.url);
  const { partDocument } = JSON.parse(readFileSync(fixture, 'utf8')).input;
  const { id, kind, edges, target } = partDocument.features.pop();
  const stock = evaluateCadPart(partDocument).outputs[0].brep;
  const x0 = 15 * Math.tan(Math.PI / 18);
  const radii = [{ at: [x0, 15, 10], radius: 5 }, { at: [x0 + 40, 15, 10], radius: 8 }];
  const result = evaluateCadPart({ ...partDocument, features: [...partDocument.features, { id, kind, edges, target, radii }] });
  const { brep, fillet: [fit] } = result.outputs[0];
  const strict = checkBrep(brep, { strict: true });
  assert.ok(strict.valid, JSON.stringify(strict.issues));
  assert.deepEqual([strict.counts.bodies, strict.counts.shells, strict.topology[0].genus], [1, 1, 0]);
  assert.ok(strict.maximumEdgeSurfaceGap < 1e-6);
  assert.ok(fit.contact < 2.5e-7 && fit.normal < 1e-4);
  assert.equal(fit.patchSupportFaces.length, fit.patches);
  const nameOf = new Map(stock.faces.map(face => [face.id, face.name]));
  const owners = fit.patchSupportFaces.map(pair => pair.map(id => nameOf.get(id)).sort().join('|'));
  assert.deepEqual([...new Set(owners)].sort(), ['e.top|f0.side2', 'e.top|g.face']);

  const faceOf = new Map(brep.faces.flatMap(face => face.loops.map(loop => [loop, face])));
  const contacts = new Set();
  const seam = [x0 + 40 / 3, 15, 16];
  const seamVertices = new Set();
  for (const edge of brep.edges) {
    const faces = brep.coedges.filter(use => use.edge === edge.id).map(use => faceOf.get(use.loop));
    const adjacent = faces.map(face => face.name.split('#')[0]);
    if (!adjacent.includes('f.face')) continue;
    const owner = adjacent.find(name => ['e.top', 'f0.side2', 'g.face'].includes(name));
    if (!owner && !adjacent.every(name => name === 'f.face')) continue;
    if (owner) contacts.add(owner);
    const sheets = faces.map(face => sheetOf(face.surface, face.sense));
    const [lo, hi] = curveDomain(edge.curve);
    for (let i = 0; i <= 16; i++) {
      const [x, y, z] = evaluateCurve(edge.curve, lo + (hi - lo) * i / 16);
      const normals = sheets.map(sheet => normalOn(sheet, ...invertOn(sheet, [x, y, z])));
      const dot = normals[0].reduce((sum, value, j) => sum + value * normals[1][j], 0);
      assert.ok(dot > Math.cos(0.001 * Math.PI / 180), edge.name + ' ' + dot);
      if (!owner) continue;
      const r = 5 + 3 * (x - x0) / 40, h = r - 6;
      // In the YZ section the centre is r above the floor and r + 4 from the upper round's axis.
      const yc = h <= 0 ? 15 + r : 11 + Math.sqrt((r + 4) ** 2 - h ** 2);
      let contact = [yc, 10];
      if (owner === 'f0.side2') {
        assert.ok(h <= 1e-6);
        contact = [15, 10 + r];
      } else if (owner === 'g.face') {
        assert.ok(h >= -1e-6);
        contact = [11 + 4 * (yc - 11) / (r + 4), 16 + 4 * h / (r + 4)];
      }
      assert.ok(Math.hypot(y - contact[0], z - contact[1]) < 1e-6);
    }
    if (owner && owner !== 'e.top') {
      for (const id of edge.vertices) {
        const p = brep.vertices.find(vertex => vertex.id === id).point;
        if (Math.hypot(...p.map((v, i) => v - seam[i])) < 1e-6) seamVertices.add(owner + ' ' + id);
      }
    }
  }
  assert.deepEqual([...contacts].sort(), ['e.top', 'f0.side2', 'g.face']);
  assert.equal(seamVertices.size, 2);
  assert.equal(new Set([...seamVertices].map(entry => entry.split(' ')[1])).size, 1);
  const reopened = loadCadPart(saveCadPart(result));
  assert.deepEqual(reopened.document, result.document);
  assert.deepEqual(reopened.outputs[0].brep, brep);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluateCadPart, tessellateBrep } from '@barocss/cad';
import { registerCadFramesOperations } from '../src/registry.ts';

registerCadFramesOperations();

/** Mesh edges (by position) not used exactly twice, body by body. */
function openEdges(brep, mesh) {
  const bodyOf = new Map(brep.faces.map(f => [f.id, brep.shells.find(s => s.id === f.shell).body]));
  const uses = new Map();
  const P = mesh.positions;
  const key = i => `${P[3 * i]},${P[3 * i + 1]},${P[3 * i + 2]}`;
  for (const f of mesh.faces) {
    for (let t = f.indexOffset; t < f.indexOffset + f.indexCount; t += 3) {
      for (let e = 0; e < 3; e++) {
        const k = `${bodyOf.get(f.faceId)} ${[key(mesh.indices[t + e]), key(mesh.indices[t + (e + 1) % 3])].sort().join(' ')}`;
        uses.set(k, (uses.get(k) ?? 0) + 1);
      }
    }
  }
  return [...uses.values()].filter(n => n !== 2).length;
}

test('tessellation: frame notch-tee cylinder faces keep zero open mesh edges (D193)', () => {
  for (const name of ['notch-v-tee', 'notch-holesaw-tee']) {
    const doc = JSON.parse(readFileSync(resolve(process.cwd(), `conformance/frk/${name}.json`), 'utf8')).input.partDocument;
    for (const o of evaluateCadPart(doc).outputs) {
      assert.equal(openEdges(o.brep, tessellateBrep(o.brep, { segmentsPerQuarter: 8 })), 0, `${name} ${o.id}`);
    }
  }
});

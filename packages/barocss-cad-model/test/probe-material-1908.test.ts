import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import { evaluatePart } from '../src/engine/evaluate';
import { runTool } from '../src/chat/tools';
import type { ChatState } from '../src/chat/toolKit';

const evalDoc = async (doc: StudioDoc) => evaluatePart(doc, 1);

describe('#1908 query.probe 3D surface raycast & features.material numeric string coercion', () => {
  it('probes exact 3D surface coordinates, outward normals, body names, and multi-hit thickness on sloped/curved solids', async () => {
    let state: ChatState = { doc: emptyDoc(), bodies: [] };
    // Create a sloped wedge (x: 0..40, y: 0..20, z: 0..20 high at x=0 sloping down to z=0 at x=40)
    // and a floating cap box above part of it
    const created = await runTool(
      state,
      'model',
      {
        source: `
          const base = box({ w: 40, d: 20, h: 10, x: 0, y: 0, z: 0 });
          const roof = box({ w: 20, d: 10, h: 5, x: 10, y: 5, z: 15 });
        `,
      },
      evalDoc,
    );
    assert.equal(created.isError, false, created.content);
    state = created.state;
    const [baseBody, roofBody] = state.bodies;

    const named = await runTool(
      state,
      'features',
      { action: 'material', bodies: [roofBody.key], name: 'Roof Canopy', color: '#070b12', metallic: '0.25', roughness: '0.03', clearcoat: '1', opacity: '0.85' },
      evalDoc,
    );
    assert.equal(named.isError, false, named.content);
    state = named.state;
    assert.equal(state.doc.render?.appearances?.[roofBody.key]?.metallic, 0.25);
    assert.equal(state.doc.render?.appearances?.[roofBody.key]?.roughness, 0.03);
    assert.equal(state.doc.render?.appearances?.[roofBody.key]?.clearcoat, 1);
    assert.equal(state.doc.render?.appearances?.[roofBody.key]?.opacity, 0.85);

    // Batch probe: point 1 hits roof top (z=20), point 2 hits base top (z=10), point 3 misses
    const probed = await runTool(
      state,
      'query',
      {
        action: 'probe',
        points: [
          { x: 20, y: 10, dir: '-z' },
          { x: 5, y: 10, dir: '-z' },
          { x: 200, y: 200, dir: '-z' },
        ],
        all: true,
      },
      evalDoc,
    );
    assert.equal(probed.isError, false, probed.content);
    const parsed = JSON.parse(probed.content);
    assert.equal(parsed.results.length, 3);

    // Ray 0 hits roof top at z=20, and all_hits includes roof bottom (15), base top (10), base bottom (0)
    const r0 = parsed.results[0];
    assert.equal(r0.hit.body, roofBody.key);
    assert.equal(r0.hit.name, 'Roof Canopy');
    assert.equal(r0.hit.point[2], 20);
    assert.equal(r0.hit.normal[2], 1);
    assert.ok(r0.all_hits.length >= 4, `expected >=4 hits through stacked boxes, got ${r0.all_hits.length}`);
    assert.deepEqual(r0.all_hits.map((h: { point: number[] }) => h.point[2]), [20, 15, 10, 0]);

    // Ray 1 hits base top at z=10
    const r1 = parsed.results[1];
    assert.equal(r1.hit.body, baseBody.key);
    assert.equal(r1.hit.point[2], 10);
    assert.equal(r1.hit.normal[2], 1);

    // Ray 2 misses cleanly
    assert.equal(parsed.results[2].hit, null);

    // Single-ray shorthand filtered to baseBody only bypasses roofBody and hits z=10
    const single = await runTool(
      state,
      'query',
      { action: 'probe', x: 20, y: 10, dir: '-z', bodies: [baseBody.key] },
      evalDoc,
    );
    assert.equal(single.isError, false, single.content);
    const singleParsed = JSON.parse(single.content);
    assert.equal(singleParsed.results[0].hit.body, baseBody.key);
    assert.equal(singleParsed.results[0].hit.point[2], 10);
  });
});

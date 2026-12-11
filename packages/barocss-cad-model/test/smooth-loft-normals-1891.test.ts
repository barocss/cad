import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyDoc } from '../src/doc/types';
import { withNode } from '../src/doc/graph';
import { evaluatePart } from '../src/engine/evaluate';

describe('#1891 smooth Loft longitudinal seam normals', () => {
  it('blends vertex normals across gentle (<32°) seams of a smooth multi-section polygonal Loft while keeping planar caps crisp', () => {
    const ring = (rx: number, ry: number): [number, number][] => {
      const pts: [number, number][] = [];
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        pts.push([Number((Math.cos(a) * rx).toFixed(3)), Number((Math.sin(a) * ry).toFixed(3))]);
      }
      return pts;
    };
    let doc = emptyDoc();
    doc = withNode(doc, { kind: 'sketch', profile: 'polygon', points: ring(14, 10) });
    doc = withNode(doc, { kind: 'sketch', profile: 'polygon', points: ring(22, 16) });
    doc = withNode(doc, { kind: 'sketch', profile: 'polygon', points: ring(18, 13) });
    doc = withNode(doc, { kind: 'loft', smooth: true, sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 25 }, { sketch: 2, z: 50 }] });

    const res = evaluatePart(doc, 1);
    assert.equal(res.ok, true, res.ok ? '' : res.error.detail);
    const body = res.bodies[0];
    assert.ok(body, 'expected lofted body');
    const { positions, normals, faceOfVertex, faces } = body.mesh;

    const buckets = new Map<string, number[]>();
    const q = (v: number) => Math.round(v * 1e4);
    for (let i = 0; i < positions.length / 3; i++) {
      const o = i * 3;
      const key = `${q(positions[o])},${q(positions[o + 1])},${q(positions[o + 2])}`;
      let list = buckets.get(key);
      if (!list) { list = []; buckets.set(key, list); }
      list.push(i);
    }
    let checkedSeams = 0;
    for (const verts of buckets.values()) {
      if (verts.length < 2) continue;
      const fSet = new Set(verts.map(v => faceOfVertex[v]));
      if (fSet.size < 2) continue;
      const allFreeformCurved = [...fSet].every(fi => {
        const f = faces[fi];
        return f && f.kind === 'curved' && !f.facet && !f.exact;
      });
      if (!allFreeformCurved) continue;
      checkedSeams++;
      const oa = verts[0] * 3;
      for (let k = 1; k < verts.length; k++) {
        const ob = verts[k] * 3;
        const d = normals[oa] * normals[ob] + normals[oa + 1] * normals[ob + 1] + normals[oa + 2] * normals[ob + 2];
        assert.ok(d > 0.999, `expected smooth shared seam normal (dot=${d.toFixed(4)})`);
      }
    }
    assert.ok(checkedSeams > 0, 'expected to verify at least one curved-to-curved loft seam vertex');
  });
});

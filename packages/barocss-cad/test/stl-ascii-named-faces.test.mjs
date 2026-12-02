import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeAsciiStl,
  encodeNamedFaceAsciiStl,
  evaluateCadPart,
  exportStl,
  outputOf,
  readStl,
  sanitizeStlSolidName,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

function parseAsciiStlBlocks(text) {
  const blocks = [];
  let current = null;
  let vertices = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('solid ')) {
      current = { name: line.slice(6), facets: [] };
      continue;
    }
    if (line.startsWith('facet normal ')) {
      vertices = [];
      continue;
    }
    if (line.startsWith('vertex ')) {
      vertices.push(line.slice(7).split(/\s+/).map(Number));
      continue;
    }
    if (line === 'endfacet' && current) {
      current.facets.push(vertices);
      continue;
    }
    if (line.startsWith('endsolid ') && current) {
      assert.equal(line.slice(9), current.name, 'endsolid name must match solid name');
      blocks.push(current);
      current = null;
    }
  }
  assert.equal(current, null, 'all solid blocks must terminate with endsolid');
  return blocks;
}

test('sanitizeStlSolidName strips spaces/special characters cleanly', () => {
  assert.equal(sanitizeStlSolidName('top face / #1'), 'top_face_1');
  assert.equal(sanitizeStlSolidName('   '), 'patch');
  assert.equal(sanitizeStlSolidName('inlet.wall-A'), 'inlet.wall-A');
});

test('exportStl ascii-named-faces writes one solid block per B-rep face with transforms & units', () => {
  const doc = part('cfd-block')
    .box({ w: 20, d: 10, h: 6 })
    .doc;
  const evaluated = evaluateCadPart(doc);
  const output = outputOf(evaluated, evaluated.outputs[0].id);
  assert.ok(output.brep.faces.length >= 6);

  const bytes = exportStl(output, { format: 'ascii-named-faces', segmentsPerQuarter: 8 });
  const text = new TextDecoder().decode(bytes);
  const blocks = parseAsciiStlBlocks(text);

  // One solid block per B-rep face, each valid non-empty solid <faceName>
  assert.equal(blocks.length, output.brep.faces.length);
  const uniqueNames = new Set(blocks.map(b => b.name));
  assert.equal(uniqueNames.size, blocks.length, 'each solid block name must be unique for OpenFOAM');
  for (const b of blocks) assert.ok(b.facets.length >= 2, `${b.name} should have at least 2 triangles`);

  // Kernel readStl can still parse triangles from ASCII STL with multiple solid blocks
  const parsed = readStl(bytes);
  assert.equal(parsed.length / 9, blocks.reduce((sum, b) => sum + b.facets.length, 0));

  // Verify transform + metre scaling (rotation 90° around X + shift +Z so minZ=0, unitScale=0.001)
  const rotX90 = [1, 0, 0, 0, 0, -1, 0, 1, 0, 0, 0, 0];
  const mBytes = exportStl(output, { format: 'ascii-named-faces', transform: rotX90, unitScale: 0.001 });
  const mBlocks = parseAsciiStlBlocks(new TextDecoder().decode(mBytes));
  const zs = mBlocks.flatMap(b => b.facets.flat().map(v => v[2]));
  assert.ok(Math.abs(Math.min(...zs) - 0) < 1e-9);
  assert.ok(Math.abs(Math.max(...zs) - 0.01) < 1e-9);
});

test('encodeNamedFaceAsciiStl deduplicates colliding face names and encodeAsciiStl writes single solid', () => {
  const pos = [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 5];
  const bytes = encodeNamedFaceAsciiStl(pos, [
    { name: 'wall a', indices: [0, 1, 2] },
    { name: 'wall a', indices: [0, 2, 3] },
  ]);
  const blocks = parseAsciiStlBlocks(new TextDecoder().decode(bytes));
  assert.deepEqual(blocks.map(b => b.name), ['wall_a', 'wall_a_2']);

  const single = encodeAsciiStl(pos, [0, 1, 2], 'single patch');
  const singleBlocks = parseAsciiStlBlocks(new TextDecoder().decode(single));
  assert.deepEqual(singleBlocks.map(b => b.name), ['single_patch']);
});

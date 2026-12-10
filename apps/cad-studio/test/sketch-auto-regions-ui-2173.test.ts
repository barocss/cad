// #2173 Part 2: Verify SketchPanel surfaces trim-free auto-detected regions and Finish honors selectedRegionIds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { detectSketchRegions, profileOf, type SketchShape } from '@barocss/cad-model/sketch';

const sketchPanelSrc = readFileSync(resolve(process.cwd(), 'src/ui/SketchPanel.tsx'), 'utf8');
const useSketchActionsSrc = readFileSync(resolve(process.cwd(), 'src/sketch/useSketchActions.ts'), 'utf8');

test('SketchPanel exposes trim-free auto-detected region chips and Finish passes selectedRegionIds', () => {
  assert.match(sketchPanelSrc, /detectSketchRegions/);
  assert.match(sketchPanelSrc, /data-sketch-auto-regions/);
  assert.match(sketchPanelSrc, /data-region-id=/);
  assert.match(sketchPanelSrc, /data-action="select-all-regions"/);
  assert.match(useSketchActionsSrc, /selectedRegionIds/);
});

test('Selecting one region of two overlapping rectangles in Studio sketch state produces a valid SketchNode', () => {
  const shapes: SketchShape[] = [
    { kind: 'rectangle', a: [0, 0], b: [20, 10], ids: ['e1', 'e2', 'e3', 'e4'] },
    { kind: 'rectangle', a: [10, 0], b: [30, 10], ids: ['e5', 'e6', 'e7', 'e8'] },
  ];
  const regions = detectSketchRegions(shapes);
  assert.equal(regions.length, 3);
  const res = profileOf(shapes, {}, { autoRegions: true, selectedRegionIds: [regions[0].id] });
  assert.ok('node' in res);
  assert.equal(res.node.profile, 'loop');
});

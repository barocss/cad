import { emptyDoc, withNode, type StudioDoc } from '../../src/engine/doc';
import type { PartInstance } from '../../src/doc/types';

/** Original parametric geometry. The first loose part can be edited independently of its copies in the racks. */
export function sharedAssembly(count: number, distinct: number, racks: number): StudioDoc {
  const sketch = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [8, 8] });
  const parts = Array.from({ length: distinct }, (_, i) => withNode(sketch, { kind: 'extrude', sketch: 0, height: 3 + i / 100 }));
  const zero = (): [number, number, number] => [0, 0, 0];
  const groups: PartInstance[] = Array.from({ length: racks }, (_, k) => ({
    id: `rack-${k}`, name: `Rack ${k + 1}`, rigidity: 'rigid', rotation: zero(),
    position: [200 * (k % 7), 200 * Math.floor(k / 7), 0], doc: { ...emptyDoc(), instances: [] },
  }));
  const root = { ...emptyDoc(), instances: [] as PartInstance[] };
  for (let i = 0; i < count; i++) {
    const group = i % racks, cell = Math.floor(i / racks);
    const part: PartInstance = {
      id: `block-${i}`, name: `Block ${i + 1}`, doc: parts[i % distinct], part: { id: `stock-${i % distinct}`, rev: 'A' },
      rotation: [0, 0, i % 4 * 90], position: i ? [10 * (cell % 20), 10 * Math.floor(cell / 20), 0] : [-20, 0, 0],
      looks: { b1: { color: ['#298baf', '#e89b40', '#a94558'][i % 3] } },
    };
    (i ? groups[group].doc.instances! : root.instances).push(part);
  }
  root.instances.push(...groups);
  return root;
}

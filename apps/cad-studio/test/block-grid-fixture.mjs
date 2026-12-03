export function gridFixture() {
  const blank = { format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nodes: [], outputs: {}, nextId: 0 };
  const part = { ...blank, nodes: [
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [8, 8] },
    { id: 'n1', kind: 'extrude', sketch: 0, height: 4 },
  ], nextId: 2, outputs: { b1: { node: 1, side: 'solid' } } };
  return { ...blank, instances: Array.from({ length: 1024 }, (_, i) => ({
    id: 'p' + i, name: 'Block ' + (i + 1), doc: part,
    position: [10 * (i % 32) - 156, 10 * Math.floor(i / 32) - 156, 0], rotation: [0, 0, 0],
  })) };
}

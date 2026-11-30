export function placedBrackets() {
  const bracket = {
    format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {},
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 12] },
      { kind: 'extrude', sketch: 0, height: 6 },
      { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [6, 6], radius: 2 },
      { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [24, 6], radius: 2 },
    ],
    outputs: { b1: { node: 3, side: 'solid' } },
  };
  const count = 120, columns = Math.ceil(Math.sqrt(count));
  return {
    format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nodes: [], outputs: {},
    instances: Array.from({ length: count }, (_, k) => ({
      id: `i${k}`, name: `bracket ${k}`, doc: bracket,
      position: [40 * (k % columns), 20 * Math.floor(k / columns), 0],
      rotation: [0, 0, 0], part: { id: 'bracket', rev: 'A' },
    })),
  };
}

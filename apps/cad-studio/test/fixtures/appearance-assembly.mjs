// A native assembly for the desktop inspector. Each contact has its own output and appearance key.
import { readFileSync } from 'node:fs';

export function appearanceAssembly() {
  const plate = JSON.parse(readFileSync(new URL('./instance-looks.bcad', import.meta.url), 'utf8'));
  const occurrence = (name, count, position) => {
    const part = { ...plate.instances[0].doc, nodes: [], outputs: {}, bodies: {}, nextId: 2 * count };
    for (let i = 0; i < count; i++) {
      const sketch = 2 * i, solid = sketch + 1, key = 'b' + solid;
      const x = 5 * (i % 16), y = 4 * Math.floor(i / 16);
      part.nodes.push({ kind: 'sketch', profile: 'rectangle', min: [x, y], max: [x + 3, y + 3], id: 'n' + sketch },
        { kind: 'extrude', sketch, height: 3 + i % 4, id: 'n' + solid });
      part.outputs[key] = { node: solid, side: 'solid' };
      part.bodies[key] = { name: i % 5 ? 'Connector contact' : 'Connector contact with a longer inspection label for housing clearance',
        color: i % 5 ? '#e8b44c' : '#909da9' };
    }
    return { id: name.toLowerCase(), name, doc: part, position, rotation: [0, 0, 0] };
  };
  return { ...plate, instances: [
    occurrence('Small', 3, [0, 32, 0]), occurrence('Large', 128, [0, 0, 0]), occurrence('Control', 3, [32, 32, 0]),
  ] };
}

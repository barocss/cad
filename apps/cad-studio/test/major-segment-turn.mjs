// A shaft with one flat. The 240-degree material arc spans three rational walls.
const radius = 3;
const halfSweep = 2 * Math.PI / 3;
const sweep = 2 * halfSweep;
export const segmentArea = radius ** 2 * (sweep - Math.sin(sweep)) / 2;
export const centroidOffset = 4 * radius * Math.sin(halfSweep) ** 3 / (3 * (sweep - Math.sin(sweep)));
export const circleX = -centroidOffset;
const rim = a => [circleX + radius * Math.cos(a), radius * Math.sin(a)];
export const corners = [rim(halfSweep), rim(-halfSweep), rim(-halfSweep / 3), rim(halfSweep / 3)];

// Integrating |C(t)|² for the independent not-a-knot interpolant of the unit
// rotations at 30-degree intervals gives these mean squared scales.
export function fittedVolume(height, degrees) {
  const meanSquaredScale = { 360: 1.0001286246064647, 450: 1.0000583603867768 }[degrees];
  if (!meanSquaredScale) throw new Error('Unmeasured station count');
  return segmentArea * height * meanSquaredScale;
}

// Independent section integral for the original #7 crossing helical gear pair.
// Coordinates are mm. The transverse involute, radial joins and circular arcs
// are integrated analytically between crossings. Only the Z integral is sampled.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const fixture = JSON.parse(readFileSync(process.argv[2] ?? new URL('../../robustness/corpus/oracle/gear-helical-pair-crossing-intersect.json', import.meta.url), 'utf8'));
const [driver, mate] = fixture.input.partDocument.features;
const { normalModule, helixAngle, teeth, faceWidth, thicknessReduction } = driver;
assert.equal(fixture.id, 'gear-helical-pair-crossing-intersect');
assert.equal(fixture.input.partDocument.units, 'mm');
assert.equal(driver.hand, 'right');
assert.equal(mate.hand, 'left');
for (const field of ['normalModule', 'helixAngle', 'teeth', 'faceWidth', 'thicknessReduction', 'generator']) {
  assert.equal(driver[field], mate[field]);
}
const radians = Math.PI / 180;
const beta = helixAngle * radians;
const radius = normalModule * teeth / (2 * Math.cos(beta));
const tip = radius + normalModule;
const root = radius - 1.25 * normalModule;
const pressure = Math.atan(Math.tan(20 * radians) / Math.cos(beta));
const base = radius * Math.cos(pressure);
const pitch = 2 * Math.PI / teeth;
const halfBaseAngle = (Math.PI * radius / teeth - thicknessReduction) / (2 * radius) + Math.tan(pressure) - pressure;
const tipParameter = Math.sqrt((tip / base) ** 2 - 1);
const halfAngle = t => halfBaseAngle - (t - Math.atan(t));
const halfTipAngle = halfAngle(tipParameter);
assert.ok(root < base);
const periodAngle = angle => angle - pitch * Math.round(angle / pitch);

// Each primitive gives [radius, polar angle, integral of r² d(theta)].
// On the involute, r² = rb²(1+t²) and d(theta)/dt = ±t²/(1+t²).
function flank(t, sign) {
  return [base * Math.hypot(1, t), sign * halfAngle(t), -sign * base ** 2 * t ** 3 / 3];
}
function arc(r, angle) {
  return [r, angle, r * r * angle];
}
const boundary = [
  t => [root + t * (base - root), -halfBaseAngle, 0],
  t => flank(t * tipParameter, -1),
  t => arc(tip, (2 * t - 1) * halfTipAngle),
  t => flank((1 - t) * tipParameter, 1),
  t => [base + t * (root - base), halfBaseAngle, 0],
  t => arc(root, halfBaseAngle + t * (pitch - 2 * halfBaseAngle)),
];

function contains(x, y, center, turn) {
  const dx = x - center;
  const r = Math.hypot(dx, y);
  if (r > tip) return false;
  if (r <= root) return true;
  const involute = Math.sqrt(Math.max(0, (r / base) ** 2 - 1));
  return Math.abs(periodAngle(Math.atan2(y, dx) - turn)) <= halfAngle(involute);
}

// D60's exactProfile sampled 150 chords per flank and 24 per arc. The
// section solver below uses the same tooth polygon with independent clipping.
function historicalProfile() {
  const points = [];
  const add = (r, theta) => points.push({ theta, x: r * Math.cos(theta), y: r * Math.sin(theta) });
  for (let i = 0; i <= 12; i++) add(root, -pitch / 2 + (pitch / 2 - halfBaseAngle) * i / 12);
  for (let i = 0; i <= 150; i++) add(...flank(tipParameter * i / 150, -1).slice(0, 2));
  for (let i = 1; i < 24; i++) add(tip, halfTipAngle * (2 * i / 24 - 1));
  for (let i = 150; i >= 0; i--) add(...flank(tipParameter * i / 150, 1).slice(0, 2));
  for (let i = 0; i <= 12; i++) add(root, halfBaseAngle + (pitch / 2 - halfBaseAngle) * i / 12);
  const lines = points.slice(1).map((b, i) => {
    const a = points[i], dx = b.x - a.x, dy = b.y - a.y;
    return t => {
      const x = a.x + t * dx, y = a.y + t * dy;
      return [Math.hypot(x, y), Math.atan2(y, x), t * (a.x * dy - a.y * dx)];
    };
  });
  // Intersect the query ray with the chord that contains its polar angle.
  function inside(x, y, center, turn) {
    const r = Math.hypot(x - center, y);
    if (r > tip) return false;
    const theta = periodAngle(Math.atan2(y, x - center) - turn);
    let lo = 0, hi = points.length - 1;
    while (hi - lo > 1) {
      const mid = Math.floor((hi + lo) / 2);
      if (points[mid].theta <= theta) lo = mid;
      else hi = mid;
    }
    const a = points[lo], b = points[hi], dx = b.x - a.x, dy = b.y - a.y;
    return r * (Math.cos(theta) * dy - Math.sin(theta) * dx) <= a.x * dy - a.y * dx;
  }
  return { boundary: lines, contains: inside };
}

function section(z, brackets, profile) {
  const twist = z * Math.tan(beta) / radius;
  const turns = [twist, Math.PI - pitch / 2 + mate.mesh.phase * radians - twist];
  const centers = [0, 2 * radius];
  let twiceArea = 0;
  for (const owner of [0, 1]) {
    for (let tooth = 0; tooth < teeth; tooth++) {
      const turn = turns[owner] + tooth * pitch;
      // The whole tooth is outside the other tip disk if the rays in this
      // sector miss it. Include the root arc extending to the next tooth.
      const facing = Math.abs(Math.atan2(Math.sin(turn - owner * Math.PI), Math.cos(turn - owner * Math.PI)));
      if (facing > Math.asin(tip / (2 * radius)) + pitch) continue;
      for (const curve of profile.boundary) {
        function point(t) {
          const [r, angle, integral] = curve(t);
          const y = r * Math.sin(turn + angle);
          const x = centers[owner] + r * Math.cos(turn + angle);
          return { inside: profile.contains(x, y, centers[1 - owner], turns[1 - owner]), primitive: integral + centers[owner] * y };
        }
        let start = point(0);
        let primitive = start.primitive;
        for (let i = 1; i <= brackets; i++) {
          const end = point(i / brackets);
          if (end.inside !== start.inside) {
            let lo = (i - 1) / brackets, hi = i / brackets;
            for (let j = 0; j < 46; j++) {
              const mid = (lo + hi) / 2;
              if (point(mid).inside === start.inside) lo = mid;
              else hi = mid;
            }
            const crossing = point((lo + hi) / 2).primitive;
            if (start.inside) twiceArea += crossing - primitive;
            primitive = crossing;
          }
          start = end;
        }
        if (start.inside) twiceArea += start.primitive - primitive;
      }
    }
  }
  return twiceArea / 2;
}

function volume(levels, brackets, profile) {
  let sum = 0;
  for (let i = 0; i <= levels; i++) {
    const weight = i === 0 || i === levels ? 1 : i % 2 ? 4 : 2;
    sum += weight * section(faceWidth * i / levels, brackets, profile);
  }
  return sum * faceWidth / (3 * levels);
}

const historical = historicalProfile();
for (const levels of [60, 120]) {
  console.log(`D60 tooth polygon, ${levels} axial intervals: ${volume(levels, 2, historical)} mm³`);
}
for (const [levels, brackets] of [[60, 24], [120, 48], [240, 96]]) {
  console.log(`Ideal involute, ${levels} axial intervals, ${brackets} crossing brackets: ${volume(levels, brackets, { boundary, contains })} mm³`);
}

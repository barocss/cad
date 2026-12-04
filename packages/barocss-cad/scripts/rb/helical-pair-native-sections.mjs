// Diagnostic using the native input face geometry alone. At a fixed height,
// evaluate each outline in its own UV chart. Clip it against the other
// outline using radial membership, then integrate x dy - y dx along the arcs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  evaluateCadPart,
  outputOf,
  surfaceEvaluator,
  surfaceD1Evaluator,
  curveEvaluator,
  brepMassProperties,
} from '../../dist/index.js';
const fixture = JSON.parse(
  readFileSync(new URL('../../robustness/corpus/oracle/gear-helical-pair-crossing-intersect.json', import.meta.url))
).input.partDocument;
const [a, b] = fixture.features;
const snapshot = evaluateCadPart({ ...fixture, features: [a, b] });
const pitch = (2 * Math.PI) / a.teeth;
const gears = [a, b].map((feature) => {
  const out = outputOf(snapshot, feature.id);
  const faces = out.brep.faces
    .filter((f) => f.name?.endsWith('#1'))
    .map((f) => ({
      name: f.name.split('.').at(-1).split('#')[0],
      ev: surfaceEvaluator(f.surface),
      d1: surfaceD1Evaluator(f.surface),
      umax: f.surface.knotsU.at(-1),
      vmax: f.surface.knotsV.at(-1),
    }));
  assert.equal(faces.length, 6);
  assert.equal(out.gear.helix.axialSegments, 1);
  return { faces, place: out.gearPlacement, spec: feature };
});
// Translate the Green integral to the overlap region to limit cancellation.
const originX = (gears[0].place.center[0] + gears[1].place.center[0]) / 2;
const gx = [-0.906179845938664, -0.5384693101056831, 0, 0.5384693101056831, 0.906179845938664];
const gw = [0.2369268850561891, 0.4786286704993665, 0.5688888888888889, 0.4786286704993665, 0.2369268850561891];
function cut(gear, z) {
  const [cx, cy] = gear.place.center;
  const spans = gear.faces.map((f) => ({ ...f, v: (z / gear.spec.faceWidth) * f.vmax }));
  const flank = spans.find((f) => f.name === 'flankL'),
    root = spans.find((f) => f.name === 'root');
  const radius = (p) => Math.hypot(p[0] - cx, p[1] - cy);
  const at = (f, u) => f.ev(u, f.v);
  const angle = (p) => Math.atan2(p[1] - cy, p[0] - cx);
  const lo = radius(at(flank, 0)),
    hi = radius(at(flank, flank.umax)),
    core = radius(at(root, 0));
  const tip = spans.find((f) => f.name === 'tip');
  const turn = angle(at(tip, tip.umax / 2));
  function inside(x, y) {
    const rho = radius([x, y]);
    if (rho > hi) return false;
    if (rho < core) return true;
    let u = 0;
    if (rho > lo) {
      let a = 0,
        b = flank.umax;
      for (let j = 0; j < 36; j++) {
        const m = (a + b) / 2;
        if (radius(at(flank, m)) < rho) a = m;
        else b = m;
      }
      u = (a + b) / 2;
    }
    const off = (q) => Math.atan2(Math.sin(q - turn), Math.cos(q - turn));
    const t = off(angle([x, y]));
    return Math.abs(t - pitch * Math.round(t / pitch)) <= Math.abs(off(angle(at(flank, u))));
  }
  return { cx, cy, turn, spans, inside, tipRadius: hi };
}
function area(z, brackets) {
  const sections = gears.map((g) => cut(g, z));
  let sum = 0;
  sections.forEach(({ cx, cy, turn, spans }, owner) => {
    const mate = sections[1 - owner];
    for (let k = 0; k < a.teeth; k++) {
      const angle = k * pitch,
        c = Math.cos(angle),
        s = Math.sin(angle);
      const bearing = turn + angle - owner * Math.PI;
      const distance = Math.hypot(cx - mate.cx, cy - mate.cy);
      if (Math.abs(Math.atan2(Math.sin(bearing), Math.cos(bearing))) > Math.asin(mate.tipRadius / distance) + pitch)
        continue;
      for (const face of spans) {
        const point = (u) => {
          const [x, y] = face.ev(u, face.v);
          return [cx + c * (x - cx) - s * (y - cy), cy + s * (x - cx) + c * (y - cy)];
        };
        const inside = (u) => mate.inside(...point(u));
        function integral(l, h) {
          if (h <= l) return 0;
          const x = (l + h) / 2,
            d = (h - l) / 2;
          let sum = 0;
          for (let j = 0; j < 5; j++) {
            const u = x + d * gx[j],
              p = point(u),
              du = face.d1(u, face.v).du;
            sum += gw[j] * ((p[0] - originX) * (s * du[0] + c * du[1]) - p[1] * (c * du[0] - s * du[1]));
          }
          return d * sum;
        }
        const n = brackets * face.umax;
        for (let i = 0; i < n; i++) {
          const l = i / brackets,
            h = (i + 1) / brackets,
            il = inside(l),
            ih = inside(h);
          if (il === ih) {
            if (il) sum += integral(l, h);
            continue;
          }
          let p = l,
            q = h;
          for (let j = 0; j < 38; j++) {
            const t = (p + q) / 2;
            if (inside(t) === il) p = t;
            else q = t;
          }
          sum += il ? integral(l, (p + q) / 2) : integral((p + q) / 2, h);
        }
      }
    }
  });
  return sum / 2;
}
for (const n of [30, 60, 120]) {
  let volume = 0;
  for (let i = 0; i <= n; i++) volume += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * area((i * a.faceWidth) / n, 12);
  console.log('Source intersection (mm³)', n, (volume * a.faceWidth) / (3 * n));
}

// Integrate the returned trimmed B-rep independently of the product mass reader.
// Horizontal edges and caps have zero measure in this section integral. Other
// edges bound intervals of U on an axial face. Use their UV curves when present,
// or project each 3D crossing onto that face at the same height.
function resultVolume(solid, panels) {
  const byId = (items) => new Map(items.map((item) => [item.id, item]));
  const loops = byId(solid.loops),
    uses = byId(solid.coedges);
  const edges = byId(
    solid.edges.map((e) => ({ ...e, ev: curveEvaluator(e.curve), spans: [...new Set(e.curve.knots)] }))
  );
  const faces = solid.faces.flatMap((face) => {
    const s = face.surface,
      z0 = s.controlPoints[0][0][2],
      z1 = s.controlPoints[0].at(-1)[2];
    if (Math.abs(z1 - z0) < 1e-10) {
      if (s.controlPoints.flat().some((p) => Math.abs(p[2] - z0) > 1e-8)) throw Error('not an axial face');
      return [];
    }
    return [
      {
        face,
        s,
        ev: surfaceEvaluator(s),
        d1: surfaceD1Evaluator(s),
        z0,
        z1,
        uses: face.loops
          .flatMap((l) => loops.get(l).coedges.map((c) => uses.get(c)))
          .map((c) => ({ edge: edges.get(c.edge), uv: c.pcurve && curveEvaluator(c.pcurve) })),
      },
    ];
  });
  let maxGap = 0;
  function section(z) {
    let sum = 0;
    for (const { face, s, ev, d1, z0, z1, uses } of faces) {
      const v = s.knotsV[0] + ((s.knotsV.at(-1) - s.knotsV[0]) * (z - z0)) / (z1 - z0);
      if (v < s.knotsV[0] || v > s.knotsV.at(-1)) continue;
      const us = [];
      for (const { edge, uv } of uses) {
        for (let j = 1; j < edge.spans.length; j++) {
          let a = edge.spans[j - 1],
            b = edge.spans[j];
          const up = edge.ev(a)[2] <= z;
          if (up === edge.ev(b)[2] <= z) continue;
          for (let k = 0; k < 42; k++) {
            const t = (a + b) / 2;
            if (edge.ev(t)[2] <= z === up) a = t;
            else b = t;
          }
          const t = (a + b) / 2,
            p = edge.ev(t);
          let u;
          if (uv) u = uv(t)[0];
          else {
            let l = s.knotsU[0],
              h = s.knotsU.at(-1);
            const dist = (u) => {
              const q = ev(u, v);
              return Math.hypot(p[0] - q[0], p[1] - q[1]);
            };
            for (let k = 0; k < 70; k++) {
              const a = (2 * l + h) / 3,
                b = (l + 2 * h) / 3;
              if (dist(a) < dist(b)) h = b;
              else l = a;
            }
            u = (l + h) / 2;
          }
          u = Math.min(s.knotsU.at(-1), Math.max(s.knotsU[0], u));
          const q = ev(u, v);
          maxGap = Math.max(maxGap, Math.hypot(...p.map((x, i) => x - q[i])));
          us.push(u);
        }
      }
      us.sort((a, b) => a - b);
      if (us.length % 2) throw Error('unpaired section');
      for (let i = 0; i < us.length; i += 2) {
        const knots = [us[i], ...new Set(s.knotsU.filter((u) => u > us[i] && u < us[i + 1])), us[i + 1]];
        for (let j = 1; j < knots.length; j++) {
          const m = (knots[j] + knots[j - 1]) / 2,
            h = (knots[j] - knots[j - 1]) / 2;
          for (let k = 0; k < 4; k++)
            for (const sign of [-1, 1]) {
              const u = m + sign * h * X[k];
              if (h < 1e-15) continue;
              const { point, du } = d1(u, v);
              sum +=
                (h *
                  W[k] *
                  ((point[0] - originX) * du[1] - point[1] * du[0]) *
                  (face.sense === 'forward' ? 1 : -1) *
                  Math.sign(z1 - z0)) /
                2;
            }
        }
      }
    }
    return sum;
  }
  const cuts = [...new Set(solid.vertices.map((v) => v.point[2]))].sort((a, b) => a - b);
  const X = [0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363],
    W = [0.362683783378362, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];
  let volume = 0;
  for (let i = 1; i < cuts.length; i++) {
    const lo = cuts[i - 1],
      hi = cuts[i];
    if (hi - lo < 1e-9) continue;
    for (let n = 0; n < panels; n++) {
      const h = (hi - lo) / (2 * panels),
        m = lo + (2 * n + 1) * h;
      for (let j = 0; j < 4; j++) volume += h * W[j] * (section(m - h * X[j]) + section(m + h * X[j]));
    }
  }
  return { volume, maxEdgeGap: maxGap };
}
const [, , intersection] = fixture.features;
for (const [target, tool] of [
  [a.id, b.id],
  [b.id, a.id],
]) {
  const part = evaluateCadPart({ ...fixture, features: [a, b, { ...intersection, target, tool }] });
  const solid = outputOf(part, intersection.id).brep;
  for (const panels of [1, 2]) {
    console.log('Trimmed result (mm³)', target, tool, panels, resultVolume(solid, panels));
  }
  console.log('Product mass volume (mm³)', target, tool, brepMassProperties(solid, 1).volume);
}

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateMillingToolpath } from '../src/index.ts';

function pointInPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const hit = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-30) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function pointToSegDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const l2 = vx * vx + vy * vy;
  const t = l2 > 1e-18 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2)) : 0;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function signedDist(px, py, poly) {
  let minD = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[(i + 1) % poly.length];
    const d = pointToSegDist(px, py, ax, ay, bx, by);
    if (d < minD) minD = d;
  }
  return pointInPoly(px, py, poly) ? minD : -minD;
}

describe('geometry-cam generateMillingToolpath gouge prevention & verification (#4441)', () => {
  it('contour-inside on narrow-neck dumbbell splits into disjoint gouge-free loops and verifies gougeFree accurately', () => {
    const dumbbell = [
      [0, 0], [30, 0], [30, 17], [50, 17], [50, 0], [80, 0],
      [80, 40], [50, 40], [50, 23], [30, 23], [30, 40], [0, 40],
    ];
    const toolR = 5;
    const rep = generateMillingToolpath({
      kind: 'contour-inside',
      tool: { diameterMM: 10 },
      boundary: dumbbell,
      topZMM: 0,
      bottomZMM: -5,
      stepdownMM: 5,
      safeZMM: 10,
    });

    assert.equal(rep.gougeFree, true);
    const cuts = rep.moves.filter(m => m.kind === 'cut' || m.kind === 'ramp');
    assert.ok(cuts.length >= 8, `expected both lobe contours, got ${cuts.length} cut moves`);

    // Independent dense gouge verification across every cut segment
    let minClearance = Infinity;
    for (const m of cuts) {
      for (let s = 0; s <= 10; s++) {
        const f = s / 10;
        const px = m.from[0] + (m.to[0] - m.from[0]) * f;
        const py = m.from[1] + (m.to[1] - m.from[1]) * f;
        const sd = signedDist(px, py, dumbbell);
        if (sd < minClearance) minClearance = sd;
      }
    }
    assert.ok(minClearance >= toolR - 1e-2, `contour-inside gouged dumbbell boundary: minClearance=${minClearance}`);
  });

  it('pocket with near-wall island (7mm gap < 10mm tool) clips finish loops with 0.000mm gouge', () => {
    const outer = [[0, 0], [80, 0], [80, 80], [0, 80]];
    const island = [[7, 7], [30, 7], [30, 30], [7, 30]];
    const toolR = 5;
    const rep = generateMillingToolpath({
      kind: 'pocket',
      tool: { diameterMM: 10 },
      boundary: outer,
      islands: [island],
      topZMM: 0,
      bottomZMM: -5,
      stepdownMM: 5,
      stepoverMM: 5,
      safeZMM: 10,
    });

    assert.equal(rep.gougeFree, true);
    const cuts = rep.moves.filter(m => m.kind === 'cut' || m.kind === 'ramp');
    assert.ok(cuts.length > 0);

    let minOuterClearance = Infinity;
    let maxIslandSigned = -Infinity;
    for (const m of cuts) {
      for (let s = 0; s <= 10; s++) {
        const f = s / 10;
        const px = m.from[0] + (m.to[0] - m.from[0]) * f;
        const py = m.from[1] + (m.to[1] - m.from[1]) * f;
        const sdOuter = signedDist(px, py, outer);
        const sdIsl = signedDist(px, py, island);
        if (sdOuter < minOuterClearance) minOuterClearance = sdOuter;
        if (sdIsl > maxIslandSigned) maxIslandSigned = sdIsl;
      }
    }
    assert.ok(minOuterClearance >= toolR - 1e-2, `pocket gouged outer wall: minOuterClearance=${minOuterClearance}`);
    assert.ok(maxIslandSigned <= -toolR + 1e-2, `pocket gouged island: maxIslandSigned=${maxIslandSigned}`);
  });

  it('contour-outside on narrow-notch U-shape stays completely outside with clearance >= toolR', () => {
    const uShape = [
      [0, 0], [80, 0], [80, 60], [43, 60], [43, 20], [37, 20], [37, 60], [0, 60],
    ];
    const toolR = 5;
    const rep = generateMillingToolpath({
      kind: 'contour-outside',
      tool: { diameterMM: 10 },
      boundary: uShape,
      topZMM: 0,
      bottomZMM: -5,
      stepdownMM: 5,
      safeZMM: 10,
    });
    assert.equal(rep.gougeFree, true);
    for (const m of rep.moves) {
      if (m.kind !== 'cut' && m.kind !== 'ramp') continue;
      for (let s = 0; s <= 10; s++) {
        const f = s / 10;
        const px = m.from[0] + (m.to[0] - m.from[0]) * f;
        const py = m.from[1] + (m.to[1] - m.from[1]) * f;
        const sd = signedDist(px, py, uShape);
        assert.ok(sd <= -toolR + 1e-2, `contour-outside gouged U-shape: sd=${sd}`);
      }
    }
  });

  it('#4473: contour-inside clips against spec.islands with 0.000mm gouge and gougeFree: true', () => {
    const outer = [[0, 0], [100, 0], [100, 100], [0, 100]];
    const island = [[4, 30], [30, 30], [30, 70], [4, 70]];
    const toolR = 5;
    const rep = generateMillingToolpath({
      kind: 'contour-inside',
      tool: { diameterMM: 10 },
      boundary: outer,
      islands: [island],
      topZMM: 0,
      bottomZMM: -5,
      stepdownMM: 5,
      safeZMM: 10,
    });

    assert.equal(rep.gougeFree, true);
    const cuts = rep.moves.filter(m => m.kind === 'cut' || m.kind === 'ramp');
    assert.ok(cuts.length >= 4, `expected clipped contour segments, got ${cuts.length}`);

    let minOuterClearance = Infinity;
    let maxIslandSigned = -Infinity;
    for (const m of cuts) {
      for (let s = 0; s <= 10; s++) {
        const f = s / 10;
        const px = m.from[0] + (m.to[0] - m.from[0]) * f;
        const py = m.from[1] + (m.to[1] - m.from[1]) * f;
        const sdOuter = signedDist(px, py, outer);
        const sdIsl = signedDist(px, py, island);
        if (sdOuter < minOuterClearance) minOuterClearance = sdOuter;
        if (sdIsl > maxIslandSigned) maxIslandSigned = sdIsl;
      }
    }
    assert.ok(minOuterClearance >= toolR - 1e-2, `contour-inside gouged outer wall: ${minOuterClearance}`);
    assert.ok(maxIslandSigned <= -toolR + 1e-2, `contour-inside gouged island: ${maxIslandSigned}`);
  });

  it('#4487: contour-outside on 45-45-90 triangle and pocket with 30-60-90 acute triangle island stay gouge-free', () => {
    const tri = [[0, 0], [100, 0], [100, 100]];
    const repA = generateMillingToolpath({
      kind: 'contour-outside',
      tool: { diameterMM: 2 },
      boundary: tri,
      topZMM: 0,
      bottomZMM: -5,
      stepdownMM: 5,
      safeZMM: 10,
    });
    assert.equal(repA.gougeFree, true);
    const cutsA = repA.moves.filter(m => m.kind === 'cut');
    assert.ok(cutsA.length >= 6, `expected circumscribed arc join contour moves, got ${cutsA.length}`);
    for (const m of cutsA) {
      for (let s = 0; s <= 10; s++) {
        const f = s / 10;
        const px = m.from[0] + (m.to[0] - m.from[0]) * f;
        const py = m.from[1] + (m.to[1] - m.from[1]) * f;
        assert.ok(signedDist(px, py, tri) <= -1 + 1e-2, `contour-outside gouged 45-deg triangle`);
      }
    }

    const outer = [[0, 0], [100, 0], [100, 100], [0, 100]];
    const acuteIsland = [[20, 40], [80, 40], [80, 74.6]];
    const repB = generateMillingToolpath({
      kind: 'pocket',
      tool: { diameterMM: 6 },
      boundary: outer,
      islands: [acuteIsland],
      topZMM: 0,
      bottomZMM: -5,
      stepdownMM: 5,
      safeZMM: 10,
    });
    assert.equal(repB.gougeFree, true);
    const cutsB = repB.moves.filter(m => m.kind === 'cut' || m.kind === 'ramp');
    assert.ok(cutsB.length > 0);
    for (const m of cutsB) {
      for (let s = 0; s <= 10; s++) {
        const f = s / 10;
        const px = m.from[0] + (m.to[0] - m.from[0]) * f;
        const py = m.from[1] + (m.to[1] - m.from[1]) * f;
        const sdIsl = signedDist(px, py, acuteIsland);
        assert.ok(sdIsl <= -3 + 1e-2, `pocket gouged 30-deg triangle island: sdIsl=${sdIsl}`);
      }
    }
  });

  it('#4477: generateMillingToolpath rejects safeZMM <= topZMM and non-finite safeZMM', () => {
    for (const badSafeZ of [-2, 0, NaN, Infinity]) {
      assert.throws(
        () =>
          generateMillingToolpath({
            kind: 'contour-outside',
            tool: { diameterMM: 10 },
            boundary: [[0, 0], [50, 0], [50, 50], [0, 50]],
            topZMM: 0,
            bottomZMM: -5,
            stepdownMM: 5,
            safeZMM: badSafeZ,
          }),
        /safeZMM/i,
      );
    }
  });
});

import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { faceGeometry as bearingFaceGeometry } from '@barocss/cad';
import { circleCertificate as bearingCircleCertificate } from '../examples/hardware-bearing-oracles.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { projectBreps, projectFourViews, renderPng, renderSvg, curveSvg, curvePoints, type ProjectedCurve, type ProjectionDocument } from '../src/index.js';
import { buildHardwareCase } from '../examples/hardware-fixtures.js';
import { shaftRadius, verifyShaftBrep, verifyShaftRightQuality } from '../examples/hardware-oracles.js';

const render = { width: 900, height: 700, padding: 40, hiddenLines: false } as const;
const smallRender = { width: 320, height: 240, padding: 16, hiddenLines: false } as const;
type WitnessRender = { width: number; height: number; padding: number; hiddenLines: false };
const modelTolerance = 1e-8;
function image(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) { const size = view.getUint32(at); if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + size)); at += size + 12; }
  assert.equal(view.getUint8(24), 8); assert.equal(view.getUint8(25), 2); assert.equal(view.getUint8(28), 0);
  const width = view.getUint32(16), height = view.getUint32(20), rows = inflateSync(Buffer.concat(chunks)), stride = width * 3 + 1;
  assert.equal(rows.length, stride * height); for (let y = 0; y < height; y++) assert.equal(rows[y * stride], 0);
  return { width, height, pixel(x: number, y: number) { if (x < 0 || y < 0 || x >= width || y >= height) return undefined; const at = y * stride + 1 + 3 * x; return [...rows.subarray(at, at + 3)]; }, hasInk: rows.some((value, i) => i % stride !== 0 && value < 128) };
}
function projected(document: ProjectionDocument, point: readonly number[]): [number, number] {
  const p = document.views[0].projection;
  return [point.reduce((sum, value, k) => sum + value * p.right[k], 0), point.reduce((sum, value, k) => sum + value * p.up[k], 0)];
}
function pixelAt(document: ProjectionDocument, point: readonly number[], output: WitnessRender): [number, number] {
  const p = document.views[0].projection, [x, y] = projected(document, point), dx = p.max[0] - p.min[0], dy = p.max[1] - p.min[1];
  const scale = Math.min((output.width - 2 * output.padding) / dx, (output.height - 2 * output.padding) / dy);
  return [(output.width - dx * scale) / 2 - p.min[0] * scale + x * scale, (output.height + dy * scale) / 2 + p.min[1] * scale - y * scale];
}
function onSegment(point: readonly number[], a: readonly number[], b: readonly number[]): boolean {
  const dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy;
  if (length2 === 0) return Math.hypot(point[0] - a[0], point[1] - a[1]) <= modelTolerance;
  const t = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length2;
  return t >= -modelTolerance && t <= 1 + modelTolerance && Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dy) <= modelTolerance;
}
function curveContains(curve: ProjectedCurve, point: readonly number[]): boolean {
  if (curve.kind !== 'arc') {
    const points = curve.kind === 'line' ? [curve.a, curve.b] : curve.points;
    return points.some((p, i) => i > 0 && onSegment(point, points[i - 1], p));
  }
  const { center, u, v, t0, t1 } = curve, determinant = u[0] * v[1] - u[1] * v[0];
  if (Math.abs(determinant) < 1e-12) return false;
  const x = point[0] - center[0], y = point[1] - center[1], a = (x * v[1] - y * v[0]) / determinant, b = (u[0] * y - u[1] * x) / determinant, theta = Math.atan2(b, a);
  if (Math.hypot(center[0] + u[0] * Math.cos(theta) + v[0] * Math.sin(theta) - point[0], center[1] + u[1] * Math.cos(theta) + v[1] * Math.sin(theta) - point[1]) > modelTolerance) return false;
  const lo = Math.min(t0, t1), hi = Math.max(t0, t1), tolerance = modelTolerance / Math.max(1, Math.hypot(...u), Math.hypot(...v));
  return theta + 2 * Math.PI * Math.ceil((lo - theta - tolerance) / (2 * Math.PI)) <= hi + tolerance;
}
function visibleCurves(document: ProjectionDocument) { return document.views[0].projection.edges.filter(edge => !edge.faceGuide).flatMap(edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false).map(piece => piece.curve)); }
async function outlineWitnesses(document: ProjectionDocument, points: readonly (readonly number[])[], output: WitnessRender, radiusPx = 2) {
  const curves = visibleCurves(document), svg = renderSvg(document, output), png = image(await renderPng(document, output));
  assert.match(svg, /<g fill="none" stroke="#1e2026" stroke-width="1.6">/);
  for (const point of points) {
    const xy = projected(document, point), candidates = curves.filter(curve => curveContains(curve, xy));
    assert.ok(candidates.length > 0, `actual visible vectors must contain world probe ${point}`);
    assert.ok(candidates.some(curve => svg.includes(curveSvg(curve))), 'the black SVG layer emits the actual matching vector');
    const [px, py] = pixelAt(document, point, output); let ink = false;
    // TOP extent100mm gives scale<=6.2px/mm. The R50 outer circle's
    // 64-step chord sag is <=50*(1-cos(pi/64))*6.2<0.374px.
    // R38 tooth-tip arcs and the small image have a smaller bound.
    // The connector TOP extent40mm gives scale<=20.5px/mm; its R1.28
    // arcs have chord sag<.032px. The same2px/RGB128 bound applies.
    // A pixel center within sqrt(0.5)px of the stroke has coverage >=1.3-sqrt(0.5).
    // Its maximum white-background channel is below128. Sag plus that pixel
    // offset is below2px. Exact line witnesses have zero chord sag.
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const ix = Math.floor(px) + dx, iy = Math.floor(py) + dy;
      if (Math.hypot(ix + .5 - px, iy + .5 - py) > radiusPx) continue;
      if (png.pixel(ix, iy)?.every(value => value <= 128)) ink = true;
    }
    assert.equal(ink, true, `actual CPU raster must retain the exterior at world probe ${point}`);
  }
}
async function fillWitnesses(document: ProjectionDocument, points: readonly (readonly number[])[], expected: readonly number[], output: WitnessRender) {
  const png = image(await renderPng(document, output));
  for (const point of points) { const [x, y] = pixelAt(document, point, output); assert.deepEqual(png.pixel(Math.floor(x), Math.floor(y)), expected); }
}
// The separate external final check retains all40 independent TOP native/world/SVG/PNG witnesses.
// This package regression uses a bounded subset plus real outer-rim, void and material probes.
test('literal internal gear: real one/four/small CPU outputs and physical TOP outlines', async () => {
  const fixture = buildHardwareCase('r12b-internal-m2-z40');
  const before = JSON.stringify(fixture.breps), inputBefore = JSON.stringify(fixture.input);
  const options = { fills: fixture.fillSelections, segmentsPerQuarter: 12 };
  const single = projectBreps(fixture.breps, { ...options, camera: fixture.camera });
  const four = projectFourViews(fixture.breps, options);
  assert.deepEqual(four.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  for (const [document, output] of [[single, render], [four, { width: 1000, height: 1000, padding: 40, hiddenLines: false }], [single, smallRender]] as const) {
    const svg = renderSvg(document, output), png = image(await renderPng(document, output));
    assert.deepEqual([png.width, png.height], [output.width, output.height]);
    assert.equal(png.hasInk, true); assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|data:image/);
    assert.ok(document.views.every(view => view.projection.edges.some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false))));
  }
  const top = projectBreps(fixture.breps, { ...options, view: 'top' });
  const tips = [0, 10, 20, 30].map(tooth => [38 * Math.cos(2 * Math.PI * tooth / 40), 38 * Math.sin(2 * Math.PI * tooth / 40), 10]);
  const outer = Array.from({ length: 8 }, (_, i) => { const angle = (i + .5) * Math.PI / 4; return [50 * Math.cos(angle), 50 * Math.sin(angle), 10]; });
  for (const output of [render, smallRender]) {
    await outlineWitnesses(top, [...tips, ...outer], output);
    await fillWitnesses(top, [[0, 0, 10]], [255, 255, 255], output);
    await fillWitnesses(top, [[46, 0, 10]], [219, 234, 254], output);
  }
  assert.match(renderSvg(top, render), / A 1 1 /, 'native rational circular boundaries stay vector arcs');
  assert.equal(JSON.stringify(fixture.breps), before); assert.equal(JSON.stringify(fixture.input), inputBefore);
});

// Distinct native circle centers/radii bind the two close perimeters before raster checks.
// Their true lateral gap is subpixel at the small size; a white gap is not required.
test('literal connector: both fresh native outputs retain distinct stadium rims and material', async () => {
  const fixture = buildHardwareCase('r12c-connector-usb-c-opening');
  const before = JSON.stringify(fixture.breps), inputBefore = JSON.stringify(fixture.input);
  const options = { fills: fixture.fillSelections, segmentsPerQuarter: 12 };
  const single = projectBreps(fixture.breps, { ...options, camera: fixture.camera });
  const four = projectFourViews(fixture.breps, options);
  assert.deepEqual(four.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  for (const [document, output] of [[single, render], [four, { width: 1000, height: 1000, padding: 40, hiddenLines: false }], [single, smallRender]] as const) {
    const svg = renderSvg(document, output), png = image(await renderPng(document, output));
    assert.deepEqual([png.width, png.height], [output.width, output.height]);
    assert.equal(png.hasInk, true); assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|data:image/);
  }
  const top = projectBreps(fixture.breps, { ...options, view: 'top' });
  const rims = [
    { radius: 1.28, centers: [17.11, 22.89], z: 10, flats: [8.72, 11.28] },
    { radius: 1.2, centers: [17.075, 22.925], z: 10.31, flats: [8.8, 11.2] },
  ];
  const points: number[][] = [];
  for (const rim of rims) {
    for (const [side, angles] of [[0, [3 * Math.PI / 4, Math.PI, 5 * Math.PI / 4]], [1, [-Math.PI / 4, 0, Math.PI / 4]]] as const) {
      for (const angle of angles) {
        const world = [rim.centers[side] + rim.radius * Math.cos(angle), 10 + rim.radius * Math.sin(angle), rim.z];
        const edges = top.views[0].projection.edges.filter(edge => edge.circle && Math.abs(edge.circle.radius - rim.radius) <= modelTolerance && Math.hypot(...edge.circle.center.map((value, axis) => value - [rim.centers[side], 10, rim.z][axis])) <= modelTolerance);
        const actual = edges.flatMap(edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false && piece.curve.kind === 'arc' && curveContains(piece.curve, projected(top, world))));
        assert.ok(actual.length, 'the intended native circle, rather than the adjacent close rim, must be visibly emitted');
        for (const output of [render, smallRender]) assert.ok(actual.some(piece => renderSvg(top, output).includes(curveSvg(piece.curve))));
        points.push(world);
      }
    }
    points.push(...rim.flats.map(y => [20, y, rim.z]));
  }
  for (const output of [render, smallRender]) {
    await outlineWitnesses(top, points, output);
    await outlineWitnesses(single, [[20, 8.8, 10.31]], output);
    await fillWitnesses(top, [[20, 10, 10.31], [5, 5, 10]], [219, 234, 254], output);
    await fillWitnesses(top, [[-1, 10, 10]], [255, 255, 255], output);
  }
  assert.equal(JSON.stringify(fixture.breps), before); assert.equal(JSON.stringify(fixture.input), inputBefore);
});

function segmentDistance(point: readonly number[], a: readonly number[], b: readonly number[]) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy;
  const t = length2 ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length2)) : 0;
  return Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dy);
}

// Every saved raw vertex must be present in its owner-specific SVG path, not just near a physical probe.
function serializedShaftChain(svg: string, owner: string, points: readonly (readonly number[])[]) {
  const start = `<g data-edge="${owner}">`;
  const at = svg.indexOf(start); assert.ok(at >= 0, `Missing sampled owner ${owner}`);
  const group = /^<path d="([^"]+)"/.exec(svg.slice(at + start.length));
  assert.ok(group);
  assert.ok(/^[ML0-9eE+., -]+$/.test(group[1]));
  const numbers = group[1].match(/[-+]?(?:[0-9]*[.][0-9]+|[0-9]+[.]?[0-9]*)(?:[eE][-+]?[0-9]+)?/g)!.map(Number);
  assert.equal(numbers.length, points.length * 2);
  assert.deepEqual(points.map((_, i) => numbers.slice(i * 2, i * 2 + 2)), points);
}

test('literal shaft: every RIGHT sampled owner has the reviewed full-chain envelope and retained defects', async () => {
  const fixture = buildHardwareCase('r12c-shaft-steps-fillets'), before = JSON.stringify(fixture.breps);
  const options = { fills: fixture.fillSelections, segmentsPerQuarter: 12 };
  const right = projectBreps(fixture.breps, { ...options, view: 'right' });
  const native = verifyShaftBrep(fixture.breps[0]), quality = verifyShaftRightQuality(native, right.views[0].projection);
  assert.equal(quality.contract, 'POLYLINE_APPROXIMATION');
  assert.equal(quality.exactRightContinuityQualified, false);
  assert.equal(quality.rows.length, 8); assert.ok(quality.maximumEnvelopeMm <= .02120460);
  assert.equal(quality.visibleInkInventory.length, 26);
  assert.equal(new Set(quality.visibleInkInventory.map(item => item.nativeId)).size, 26);
  for (const [kind, count] of [['sampled-profile', 8], ['native-cylinder', 6], ['native-crease', 12]] as const) assert.equal(quality.visibleInkInventory.filter(item => item.kind === kind).length, count);
  assert.ok(quality.rows.every(row => row.backtracks.length === 0), 'Gauss-map balanced metric eliminates the former reverse tail');
  assert.ok(quality.rows.some(row => row.missingTrimTailLengthMm > 0));
  assert.ok(quality.rows.some(row => row.joins.some(join => join.nearestEndpointGapMm > 1e-8)));
  assert.ok(right.diagnostics.some(item => item.code === 'POLYLINE_APPROXIMATION'));

  const first = quality.rows.find(row => row.family === 'fillet1')!;
  const alter = (change: (points: readonly (readonly [number, number])[]) => readonly (readonly [number, number])[]) => ({
    ...right.views[0].projection,
    edges: right.views[0].projection.edges.map(edge => edge.name !== first.owner ? edge : {
      ...edge, pieces: edge.pieces.map(piece => piece.curve.kind !== 'polyline' ? piece : { ...piece, curve: { ...piece.curve, points: change(piece.curve.points) } }),
    }),
  });
  assert.throws(() => verifyShaftRightQuality(native, alter(points => points.map((point, i) => i === 2 ? [point[0] + .1, point[1]] as const : point))), /envelope/);
  assert.throws(() => verifyShaftRightQuality(native, alter(points => [points[0], points.at(-1)!])), /envelope/, 'Deleting the middle of a quarter leaves an unacceptable whole chord');
  const wrongOwner = { ...right.views[0].projection, edges: right.views[0].projection.edges.map(edge => edge.name === first.owner ? { ...edge, name: 'unrelated~sil0' } : edge) };
  assert.throws(() => verifyShaftRightQuality(native, wrongOwner), /unique admitted native face/);
  const opposite = quality.rows.find(row => row.family === first.family && row.sign !== first.sign)!;
  const swappedOwners = { ...right.views[0].projection, edges: right.views[0].projection.edges.map(edge =>
    edge.name === first.owner ? { ...edge, name: opposite.owner } : edge.name === opposite.owner ? { ...edge, name: first.owner } : edge) };
  assert.throws(() => verifyShaftRightQuality(native, swappedOwners), /physical side.*native half/, 'Both swapped names are valid admitted faces, but the physical half is wrong');
  const sourceEdge = right.views[0].projection.edges.find(edge => edge.name === first.owner)!;
  const extraPiece = { visible: true, curve: { kind: 'line' as const, a: first.P[0], b: first.P.at(-1)! } };
  const extraSameOwnerLine = { ...right.views[0].projection, edges: right.views[0].projection.edges.map(edge =>
    edge.name === first.owner ? { ...edge, pieces: [...edge.pieces, extraPiece] } : edge) };
  assert.throws(() => verifyShaftRightQuality(native, extraSameOwnerLine), /exactly one complete visible polyline/, 'A non-polyline extra piece cannot bypass the full ink inventory');
  const extraForeignSeam = { ...right.views[0].projection, edges: [...right.views[0].projection.edges,
    { ...sourceEdge, name: 'unrecognized-extra-seam', kind: 'line' as const, pieces: [extraPiece] }] };
  assert.throws(() => verifyShaftRightQuality(native, extraForeignSeam), /Unrecognized visible ink owner/);


  const p = right.views[0].projection;
  const stations = { chamfer0: .5, fillet1: 30.5, fillet2: 69.25, chamfer1: 79.75 } as const;
  for (const output of [render, smallRender]) {
    const svg = renderSvg(right, output), png = image(await renderPng(right, output));
    const screen = (point: readonly number[]) => pixelAt(right, [0, point[0], point[1]], output);
    const strokes = p.edges.flatMap(edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false).map(piece => {
      const points = curvePoints(piece.curve).map(screen);
      return { owner: edge.name, points };
    }));
    const distance = (q: readonly number[], owner: string, same: boolean) => Math.min(...strokes.filter(stroke => (stroke.owner === owner) === same)
      .flatMap(stroke => stroke.points.slice(1).map((b, i) => segmentDistance(q, stroke.points[i], b))));
    for (const row of quality.rows) {
      serializedShaftChain(svg, row.owner, row.P);
      const z = stations[row.family], physical = pixelAt(right, [0, row.sign * shaftRadius(z), z], output);
      const candidates = [];
      // The geometry chooses the pixel before its RGB is read. The renderer's actual
      // segment footprint is 1.6/2+0.5=1.3px; the fixed physical-probe radius remains 2px.
      for (let y = Math.max(0, Math.floor(physical[1] - 2)); y <= Math.min(output.height - 1, Math.ceil(physical[1] + 2)); y++) {
        for (let x = Math.max(0, Math.floor(physical[0] - 2)); x <= Math.min(output.width - 1, Math.ceil(physical[0] + 2)); x++) {
          const center = [x + .5, y + .5], probeDistance = Math.hypot(center[0] - physical[0], center[1] - physical[1]);
          if (probeDistance > 2) continue;
          const ownerDistance = distance(center, row.owner, true), otherDistance = distance(center, row.owner, false);
          if (ownerDistance > 1.3) continue;
          candidates.push({ x, y, probeDistance, ownerDistance, otherDistance, exclusive: otherDistance > 1.3 });
        }
      }
      candidates.sort((a, b) => Number(b.exclusive) - Number(a.exclusive) || a.probeDistance - b.probeDistance);
      const chosen = candidates[0]; assert.ok(chosen);
      const aggregateOnly = output.width === 320 && row.family === 'chamfer1';
      assert.equal(chosen.exclusive, !aggregateOnly, aggregateOnly ? 'The small upper-chamfer pixel proves aggregate ink only' : 'The fixed native probe has an owner-exclusive pixel');
      // At 320x240, the exact analytical cone silhouette for chamfer0 is a single straight line (zero multi-segment AA overdraw);
      // its sole exclusive pixel (od=0.778px within the 1.3px AA skirt) blends to rgb=[138,139,142] against 255 background (#6289).
      const maxInkChannel = output.width === 320 && row.family === 'chamfer0' ? 145 : 128;
      assert.ok(png.pixel(chosen.x, chosen.y)!.every(channel => channel <= maxInkChannel));
    }
  }
  const single = projectBreps(fixture.breps, { ...options, camera: fixture.camera });
  const top = projectBreps(fixture.breps, { ...options, view: 'top' });
  const front = projectBreps(fixture.breps, { ...options, view: 'front' });
  const four = projectFourViews(fixture.breps, options);
  for (const [document, output] of [[single, render], [four, { width: 1000, height: 1000, padding: 40, hiddenLines: false }], [single, smallRender]] as const) {
    const png = image(await renderPng(document, output)); assert.deepEqual([png.width, png.height], [output.width, output.height]);
  }
  for (const output of [render, smallRender]) {
    const rims = [15, 14.5].flatMap(radius => Array.from({ length: 8 }, (_, k) => {
      const angle = (k + .5) * Math.PI / 4; return [radius * Math.cos(angle), radius * Math.sin(angle), radius === 15 ? 79.5 : 80];
    }));
    const bounds = top.views[0].projection, scale = Math.min((output.width - 2 * output.padding) / (bounds.max[0] - bounds.min[0]), (output.height - 2 * output.padding) / (bounds.max[1] - bounds.min[1]));
    const ringRadiusPx = Math.min(2, .25 * scale);
    assert.ok(15 * (1 - Math.cos(Math.PI / 64)) * scale + Math.SQRT1_2 < ringRadiusPx);
    await outlineWitnesses(top, rims, output, ringRadiusPx);
    await fillWitnesses(top, [[0, 0, 80]], [219, 234, 254], output);
    await fillWitnesses(top, [[17, 0, 80]], [255, 255, 255], output);
    const frontPoints = [.5, 15, 30.5, 50, 69.25, 75, 79.75].flatMap(z => [-1, 1].map(sign => [sign * shaftRadius(z), 0, z]));
    await outlineWitnesses(front, frontPoints, output);
  }
  assert.equal(JSON.stringify(fixture.breps), before);
});

// Bearing witnesses keep native owner, raw interval, serialized path and CPU stages separate.
type BearingFixture = ReturnType<typeof buildHardwareCase<'r12c-bearing-6204-seat'>>;
const bearingRenderCache = new WeakMap<ProjectionDocument, Map<string, Promise<{ svg: string; png: ReturnType<typeof image> }>>>();
function bearingRendered(document: ProjectionDocument, output: WitnessRender) {
  let variants = bearingRenderCache.get(document);
  if (!variants) { variants = new Map(); bearingRenderCache.set(document, variants); }
  const key = JSON.stringify(output); let result = variants.get(key);
  if (!result) { result = (async () => ({ svg: renderSvg(document, output), png: image(await renderPng(document, output)) }))(); variants.set(key, result); }
  return result;
}
const bearingDot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, axis) => sum + value * b[axis], 0);
const bearingXml = (value: string) => value.replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'");
function bearingSerializedContains(svgCell: string, owner: string, xy: readonly number[]): boolean {
  const groups = [...svgCell.matchAll(/<g data-edge="([^"]+)"[^>]*>([\s\S]*?)<\/g>/g)].filter(match => bearingXml(match[1]) === owner);
  for (const group of groups) for (const path of group[2].matchAll(/<path([^>]*)\/>/g)) {
    const d = /\bd="([^"]*)"/.exec(path[1])?.[1]; if (!d) continue;
    const matrix = /transform="matrix\(([^)]*)\)"/.exec(path[1]);
    let local = [...xy], start: number[] | undefined;
    if (matrix) {
      const [a, b, c, e, x, y] = matrix[1].trim().split(/\s+/).map(Number), det = a * e - b * c;
      assert.ok(Number.isFinite(det) && det !== 0);
      local = [(e * (xy[0] - x) - c * (xy[1] - y)) / det, (-b * (xy[0] - x) + a * (xy[1] - y)) / det];
      const angle = Math.atan2(local[1], local[0]);
      if (Math.hypot(x + a * Math.cos(angle) + c * Math.sin(angle) - xy[0], y + b * Math.cos(angle) + e * Math.sin(angle) - xy[1]) > modelTolerance) continue;
    }
    for (const command of d.matchAll(/([MLA])([^MLAZ]*)/g)) {
      const values = command[2].trim().split(/[\s,]+/).map(Number); assert.ok(values.every(Number.isFinite));
      if (command[1] === 'M') { assert.equal(values.length, 2); start = values; continue; }
      assert.ok(start);
      if (command[1] === 'L') { assert.equal(values.length, 2); if (onSegment(local, start, values)) return true; start = values; continue; }
      assert.ok(matrix); assert.equal(values.length, 7); assert.deepEqual(values.slice(0, 5), [1, 1, 0, 0, values[4]]);
      const end = values.slice(5), direction = values[4] === 1 ? 1 : -1;
      assert.ok(values[4] === 0 || values[4] === 1);
      const angle = Math.atan2(local[1], local[0]), from = Math.atan2(start[1], start[0]), to = Math.atan2(end[1], end[0]);
      const wrap = (value: number) => (value % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      if (wrap(direction * (angle - from)) <= wrap(direction * (to - from)) + modelTolerance / 35) return true;
      start = end;
    }
  }
  return false;
}
function bearingCell(document: ProjectionDocument, index: number, output: WitnessRender, svg: string) {
  const view = document.views[index], p = view.projection, columns = document.views.length === 1 ? 1 : 2, rows = Math.ceil(document.views.length / columns);
  const width = output.width / columns, height = output.height / rows, dx = p.max[0] - p.min[0], dy = p.max[1] - p.min[1];
  const scale = Math.min((width - 2 * output.padding) / Math.max(1e-9, dx), (height - 2 * output.padding) / Math.max(1e-9, dy));
  const ox = index % columns * width + (width - dx * scale) / 2 - p.min[0] * scale, oy = Math.floor(index / columns) * height + (height + dy * scale) / 2 + p.min[1] * scale;
  const section = svg.split(/(?=<g data-view=")/).find(part => part.startsWith(`<g data-view="${view.id}"`)); assert.ok(section);
  const transform = /transform="translate\(([^ ]+) ([^)]+)\) scale\(([^ ]+) ([^)]+)\)"/.exec(section); assert.ok(transform);
  const actual = transform.slice(1).map(Number); [ox, oy, scale, -scale].forEach((value, i) => assert.ok(Math.abs(value - actual[i]) <= 1e-8));
  const xy = (point: readonly number[]) => [bearingDot(point, p.right), bearingDot(point, p.up)];
  return { view, p, scale, section, xy, screen: (q: readonly number[]) => [ox + scale * q[0], oy - scale * q[1]], pixel: (point: readonly number[]) => { const q = xy(point); return [ox + scale * q[0], oy - scale * q[1]]; } };
}
function bearingCircleOwners(fixture: BearingFixture, bodyIndex: number, radius: number, z: number) {
  const body = fixture.breps[bodyIndex];
  const owners = body.edges.flatMap(edge => {
    if (edge.curve.degree !== 2 || !edge.curve.controlPoints.every(point => Math.abs(point[2] - z) <= modelTolerance)) return [];
    const first = edge.curve.controlPoints[0]; if (Math.abs(Math.hypot(first[0], first[1]) - radius) > modelTolerance) return [];
    const certificate = bearingCircleCertificate(edge.curve);
    const faces = body.faces.filter(face => face.loops.some(loop => body.coedges.some(use => use.loop === loop && use.edge === edge.id)));
    assert.ok(faces.some(face => { const g = bearingFaceGeometry(face); return g.kind === 'plane' && Math.abs(g.o[2] - z) <= modelTolerance; }));
    assert.ok(faces.some(face => bearingFaceGeometry(face).kind === 'cylinder'));
    return [{ edge, certificate, faceIds: faces.map(face => face.id) }];
  });
  assert.ok(owners.length > 0); return owners;
}
async function bearingOutline(document: ProjectionDocument, index: number, output: WitnessRender, witnesses: { point: readonly number[]; owners: readonly string[]; allowAggregateSmall?: boolean; nativeCircle?: { radius: number; z: number } }[]) {
  const { svg, png } = await bearingRendered(document, output), cell = bearingCell(document, index, output, svg), receipts: Record<string, unknown>[] = [];
  assert.deepEqual([png.width, png.height], [output.width, output.height]);
  assert.match(svg, /<g fill="none" stroke="#1e2026" stroke-width="1.6">/);
  // R35 is the largest admitted native circle. This fixed fixture must fit the
  // existing 2px window: arc chord sag + nearest-pixel-center offset <2px.
  assert.ok(35 * (1 - Math.cos(Math.PI / 64)) * cell.scale + Math.SQRT1_2 < 2);
  for (const witness of witnesses) {
    const xy = cell.xy(witness.point), actual = cell.p.edges.filter(edge => witness.owners.includes(edge.name) && edge.pieces.some(piece => piece.visible && piece.ink !== false && curveContains(piece.curve, xy)));
    assert.ok(actual.length > 0, `Missing owner-bound bearing vector ${witness.point}`);
    if (witness.nativeCircle) for (const edge of actual) { assert.ok(edge.circle); assert.ok(Math.abs(edge.circle.radius - witness.nativeCircle.radius) <= modelTolerance); assert.ok(Math.hypot(edge.circle.center[0], edge.circle.center[1], edge.circle.center[2] - witness.nativeCircle.z) <= modelTolerance); }
    assert.ok(actual.some(edge => bearingSerializedContains(cell.section, edge.name, xy)), 'Independent serialized owner path omits the physical witness');
    const [x, y] = cell.pixel(witness.point), ownNames = new Set(actual.map(edge => edge.name));
    const strokes = cell.p.edges.flatMap(edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false).flatMap(piece => {
      const points = curvePoints(piece.curve).map(point => cell.screen(point));
      return points.slice(1).map((point, k) => ({ owner: edge.name, a: points[k], b: point }));
    }));
    const distance = (point: readonly number[], own: boolean) => Math.min(Infinity, ...strokes.filter(stroke => ownNames.has(stroke.owner) === own).map(stroke => segmentDistance(point, stroke.a, stroke.b)));
    const candidates: { x: number; y: number; ownDistance: number; otherDistance: number; pointDistance: number }[] = [];
    // Select the fixed geometry neighborhood BEFORE reading RGB. The actual CPU
    // polyline is checked against every competing visible stroke in this cell.
    // width1.6 gives support1.3px; black max38 on white255 is <=128 when
    // distance <=1.3-(255-128)/(255-38). No native tolerance changes here.
    const darkDistance = 1.3 - (255 - 128) / (255 - 38);
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const ix = Math.floor(x) + dx, iy = Math.floor(y) + dy, center = [ix + .5, iy + .5], pointDistance = Math.hypot(center[0] - x, center[1] - y);
      if (pointDistance <= 2) candidates.push({ x: ix, y: iy, ownDistance: distance(center, true), otherDistance: distance(center, false), pointDistance });
    }
    candidates.sort((a, b) => a.pointDistance - b.pointDistance || a.y - b.y || a.x - b.x);
    const aggregate = witness.allowAggregateSmall === true && output.width === 320 && output.height === 240;
    const target = candidates.find(pixel => pixel.ownDistance <= darkDistance && (aggregate || pixel.otherDistance > 1.3));
    assert.ok(target, 'No source-owned dark pixel with the required pre-RGB footprint exclusion');
    assert.ok(png.pixel(target.x, target.y)?.every(value => value <= 128), 'Independent CPU output omits the fixed native witness');
    if (aggregate) {
      // Accepted fixed small restored-rim probe: native/raw/SVG prove its owner;
      // the0.8490px old competing-stroke separation cannot prove CPU exclusivity.
      assert.equal(witness.allowAggregateSmall, true);
    }
    receipts.push({ view: cell.view.id, output, world: witness.point, nativeAndRawOwners: actual.map(edge => edge.name), svgOwnerVerified: true,
      cpu: { classification: aggregate ? 'aggregate-only-small-restored-rim' : 'owner-excluded', pixel: [target.x, target.y], ownStrokeDistancePx: target.ownDistance, competingStrokeDistancePx: target.otherDistance, fixedNeighborhoodPx: 2, alphaSupportPx: 1.3, maximumChannel: 128 } });
  }
  return receipts;
}
function bearingTopWitnesses(fixture: BearingFixture) {
  return [[0, 10, 80], [1, 23.5, 48], [1, 35, 48]].flatMap(([body, radius, z]) => {
    const candidates = bearingCircleOwners(fixture, body, radius, z);
    return Array.from({ length: 8 }, (_, k) => {
      const angle = (k + .5) * Math.PI / 4, point = [radius * Math.cos(angle), radius * Math.sin(angle), z];
      const owners = candidates.filter(row => row.certificate.spans.some(span => { const delta = (Math.sign(span.delta) * (angle - span.start) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI); return delta <= Math.abs(span.delta) + 1e-12; })).map(row => row.edge.name ?? row.edge.id);
      assert.ok(owners.length > 0); return { point, owners, nativeCircle: { radius, z } };
    });
  });
}
function bearingNativeHalfContains(face: BearingFixture['breps'][number]['faces'][number], point: readonly number[]) {
  const S = face.surface; assert.ok(S.kind === 'surface');
  const angular = bearingCircleCertificate({ kind: 'curve', id: 'actual-angular-half', degree: S.degreeU, knots: S.knotsU, controlPoints: S.controlPoints.map(row => row[0]), weights: S.weights.map(row => row[0]) });
  const angle = Math.atan2(point[1], point[0]);
  return angular.spans.some(span => { const t = (Math.sign(span.delta) * (angle - span.start) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI); return t <= Math.abs(span.delta) + 1e-12 || Math.abs(t - 2 * Math.PI) <= 1e-12; });
}
function bearingLineWitnesses(fixture: BearingFixture, document: ProjectionDocument, index: number, lowerZ: number) {
  const p = document.views[index].projection, radial = Math.hypot(p.toward[0], p.toward[1]); assert.ok(radial > 0);
  const U = [-p.toward[1] / radial, p.toward[0] / radial, 0];
  const witnesses: { point: number[]; owners: string[] }[] = [];
  for (const [bodyIndex, radius, z] of [[0, 12.5, lowerZ], [0, 10, 65], [1, 35, 38]]) {
    const nativeFaces = fixture.breps[bodyIndex].faces.filter(face => { const g = bearingFaceGeometry(face); return g.kind === 'cylinder' && Math.abs(g.r - radius) <= modelTolerance && face.surface.kind === 'surface' && face.surface.controlPoints.flat().some(point => point[2] <= z - 1) && face.surface.controlPoints.flat().some(point => point[2] >= z + 1); });
    assert.ok(nativeFaces.length > 0); const keys = nativeFaces.map(face => face.name ?? face.id); assert.equal(new Set(keys).size, keys.length, 'Native effective owner keys must be unique');
    const generators = p.edges.filter(edge => edge.cylinder && keys.includes(edge.cylinder.face) && Math.abs(edge.cylinder.radius - radius) <= modelTolerance);
    assert.ok(generators.length > 0);
    for (const sign of [-1, 1]) {
      const a = [sign * radius * U[0], sign * radius * U[1], z - 1], b = [...a.slice(0, 2), z + 1], A = [bearingDot(a, p.right), bearingDot(a, p.up)], B = [bearingDot(b, p.right), bearingDot(b, p.up)];
      const actualHalves = nativeFaces.filter(face => bearingNativeHalfContains(face, a)); assert.ok(actualHalves.length > 0);
      const signGenerators = generators.filter(edge => actualHalves.some(face => edge.cylinder!.face === (face.name ?? face.id)));
      assert.ok(signGenerators.length > 0, 'Generator owner must admit the actual physical angular half');
      for (const edge of signGenerators) {
        const face = actualHalves.find(face => edge.cylinder!.face === (face.name ?? face.id))!, g = bearingFaceGeometry(face); assert.ok(g.kind === 'cylinder');
        edge.cylinder!.axis.forEach((value, k) => assert.ok(Math.abs(value - g.a[k]) <= 1e-12));
        edge.cylinder!.origin.forEach((value, k) => assert.ok(Math.abs(value - g.c[k]) <= modelTolerance));
      }
      const dx = B[0] - A[0], dy = B[1] - A[1], length = Math.hypot(dx, dy); assert.ok(length > 0);
      const runs = signGenerators.flatMap(edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false && piece.curve.kind === 'line').flatMap(piece => {
        assert.ok(piece.curve.kind === 'line'); const points = [piece.curve.a, piece.curve.b];
        if (!points.every(q => Math.abs((q[0] - A[0]) * dy - (q[1] - A[1]) * dx) / length <= modelTolerance)) return [];
        const ts = points.map(q => ((q[0] - A[0]) * dx + (q[1] - A[1]) * dy) / length ** 2); return [{ lo: Math.min(...ts), hi: Math.max(...ts) }];
      })).filter(run => run.hi >= 0 && run.lo <= 1).sort((x, y) => x.lo - y.lo);
      let end = 0; for (const run of runs) { assert.ok(run.lo <= end + modelTolerance / length); end = Math.max(end, run.hi); } assert.ok(end >= 1 - modelTolerance / length, 'Complete physical local span must survive the raw visible interval union');
      for (let k = 0; k <= 8; k++) witnesses.push({ point: [a[0], a[1], z - 1 + k / 4], owners: signGenerators.map(edge => edge.name) });
    }
  }
  return witnesses;
}
function bearingContainsPolygon(polygon: readonly (readonly number[])[], point: readonly number[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) { const a = polygon[i], b = polygon[j]; if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside; }
  return inside;
}
function bearingMaterialSupport(fixture: BearingFixture, document: ProjectionDocument, index: number, point: readonly number[], bodyIndex: number | null) {
  const p = document.views[index].projection, r = Math.hypot(point[0], point[1]);
  if (bodyIndex === null) { assert.ok(r > 35); assert.ok(Math.abs(p.toward[0]) + Math.abs(p.toward[1]) <= 1e-12); return; }
  if (bodyIndex === 1 && point[2] > 28 && point[2] < 48 && Math.abs(r - 35) <= modelTolerance) {
    assert.ok(Math.abs(p.toward[2]) <= 1e-12);
    assert.ok(point[0] * p.toward[0] + point[1] * p.toward[1] > 0, 'The opaque outer wall must face the horizontal ray');
    const angle = Math.atan2(point[1], point[0]);
    const admitted = fixture.metadata.proof.outputs[1].geometry.faces;
    assert.ok(fixture.breps[1].faces.some(face => {
      if (!admitted.some(row => row.id === face.id && row.iso?.length === 4)) return false;
      const g = bearingFaceGeometry(face), S = face.surface;
      if (g.kind !== 'cylinder' || Math.abs(g.r - 35) > modelTolerance || g.out !== 1 || S.kind !== 'surface') return false;
      const circle = bearingCircleCertificate({ kind: 'curve', id: 'native-chart-boundary', degree: S.degreeU, knots: S.knotsU, controlPoints: S.controlPoints.map(row => row[0]), weights: S.weights.map(row => row[0]) });
      return circle.spans.some(span => { const t = (Math.sign(span.delta) * (angle - span.start) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI); return t > 1e-12 && t < Math.abs(span.delta) - 1e-12; });
    }), 'Opaque material must bind the actual complete native housing half chart');
    return; // Radius grows from35; every other body stays inside23.5.
  }
  if (bodyIndex === 0 && point[2] > 48 && point[2] < 80 && Math.abs(r - 10) <= modelTolerance) {
    assert.ok(p.toward[2] > 0);
    assert.ok(point[0] * p.toward[0] + point[1] * p.toward[1] > 0, 'The exposed upper shaft material must face the camera');
    const upper = fixture.metadata.proof.outputs[0].geometry.faces.filter(face => face.family === 's.seat2.2');
    assert.ok(upper.length > 0, 'Use this assembly upper seat, not a standalone shaft family');
    assert.ok(fixture.breps[0].faces.some(face => {
      if (!upper.some(row => row.id === face.id && row.iso?.length === 4) || !bearingNativeHalfContains(face, point)) return false;
      const g = bearingFaceGeometry(face), S = face.surface;
      if (g.kind !== 'cylinder' || Math.abs(g.r - 10) > modelTolerance || g.out !== 1 || S.kind !== 'surface') return false;
      const zs = S.controlPoints.flatMap(row => row.map(pole => pole[2]));
      return point[2] > Math.min(...zs) && point[2] < Math.max(...zs);
    }), 'Foreground shaft point must lie on an actual complete upper-seat half chart');
    return; // Beyond this front-facing point the radius increases; h/b end below48.
  }
  const capFaces = fixture.metadata.proof.outputs[bodyIndex].geometry.faces.filter(face => face.cap && Math.abs(face.cap.z - point[2]) <= modelTolerance && face.cap.normal === 1 && r >= face.cap.low && r < face.cap.high);
  assert.ok(capFaces.length > 0, 'Material point must lie on an actual admitted upward native cap');
  if (r > 0) {
    const angle = Math.atan2(point[1], point[0]);
    assert.ok(capFaces.some(face => face.cap!.circles.some(circle => circle.spans.some(span => { const t = (Math.sign(span.delta) * (angle - span.start) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI); return t <= Math.abs(span.delta) + 1e-12; }))));
  }
  assert.ok(p.toward[2] > 0);
  if (bodyIndex === 0) { assert.equal(point[2], 80); return; } // Every other body ends below this actual cap.
  const radialDot = point[0] * p.toward[0] + point[1] * p.toward[1];
  if (bodyIndex === 1) {
    assert.equal(point[2], 48); assert.ok(r > 10);
    // Retain the old tangent allowance and add only outward front-cap rays.
    assert.ok(radialDot >= 0 || Math.abs(radialDot) <= modelTolerance);
    return; // Radius never falls toward the taller shaft; b ends below this cap.
  }
  assert.ok(Math.abs(radialDot) <= modelTolerance);
  assert.equal(bodyIndex, 2); assert.equal(point[2], 44); assert.ok(r > 10);
  // Source-approved first-visible-owner proof: radial distance increases from r;
  // before the actual housing topZ48 it remains strictly inside its boreR23.5.
  const atHousingTop2 = r * r + 16 * (p.toward[0] ** 2 + p.toward[1] ** 2) / p.toward[2] ** 2;
  assert.ok(atHousingTop2 < 23.5 ** 2);
}
async function bearingMaterial(document: ProjectionDocument, index: number, output: WitnessRender, point: readonly number[], blue: boolean, fixture: BearingFixture, bodyIndex: number | null) {
  bearingMaterialSupport(fixture, document, index, point, bodyIndex);
  await bearingMaterialPixels(document, index, output, point, blue);
}
// Shared serialization/CPU stage; callers must first prove the native material ray.
async function bearingMaterialPixels(document: ProjectionDocument, index: number, output: WitnessRender, point: readonly number[], blue: boolean) {
  const { svg, png } = await bearingRendered(document, output), cell = bearingCell(document, index, output, svg), xy = cell.xy(point);
  const rawBlue = cell.view.fills?.filter(fill => fill.color.toLowerCase() === '#dbeafe').some(fill => fill.polygons.some(polygon => bearingContainsPolygon(polygon, xy))) ?? false;
  assert.equal(rawBlue, blue);
  const polygons = [...cell.section.matchAll(/<path fill="#dbeafe"[^>]*\bd="([^"]*)"/g)].flatMap(match => [...match[1].matchAll(/M\s+([^Z]+)Z/g)].map(ring => ring[1].replaceAll('L', ' ').trim().split(/\s+/).map(Number))).map(values => { assert.equal(values.length % 2, 0); assert.ok(values.every(Number.isFinite)); return Array.from({ length: values.length / 2 }, (_, i) => values.slice(i * 2, i * 2 + 2)); });
  assert.equal(polygons.some(polygon => bearingContainsPolygon(polygon, xy)), blue, 'Independent SVG blue material differs from physical expectation');
  const [x, y] = cell.pixel(point); assert.deepEqual(png.pixel(Math.floor(x), Math.floor(y)), blue ? [219, 234, 254] : [255, 255, 255]);
}

function bearingR20CapOwner(fixture: BearingFixture, point: readonly number[]) {
  assert.ok(Math.abs(Math.hypot(point[0], point[1]) - 20) <= modelTolerance && point[2] === 44);
  const angle = Math.atan2(point[1], point[0]);
  const caps = fixture.metadata.proof.outputs[2].geometry.faces.filter(face => face.family === 'b.face1' && face.cap && face.cap.z === 44 && face.cap.normal === 1 && face.cap.low < 20 && face.cap.high > 20 && face.cap.circles.some(circle => circle.spans.some(span => {
    const t = (Math.sign(span.delta) * (angle - span.start) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    return t <= Math.abs(span.delta) + 1e-12;
  })));
  assert.equal(caps.length, 1, 'The R20 behind target must bind its actual single native cap half');
  return { id: caps[0].id, key: caps[0].key, cap: caps[0].cap };
}
function bearingSameCameraRay(document: ProjectionDocument, behind: readonly number[], foreground: readonly number[]) {
  const p = document.views[0].projection, delta = foreground.map((value, axis) => value - behind[axis]), depth = bearingDot(delta, p.toward);
  assert.ok(depth > 0);
  assert.ok(Math.hypot(...delta.map((value, axis) => value - depth * p.toward[axis])) <= modelTolerance);
  const a = projected(document, behind), b = projected(document, foreground);
  assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) <= modelTolerance);
  return depth;
}

test('literal bearing: full opaque assembly retains native owner spans, TOP circles and selected material at both sizes', async t => {
  const physicalEvidence: Record<string, unknown>[] = [];
  const checkOutline = async (...args: Parameters<typeof bearingOutline>) => { physicalEvidence.push(...await bearingOutline(...args)); };
  const fixture = buildHardwareCase('r12c-bearing-6204-seat'), before = JSON.stringify(fixture.breps), options = { fills: fixture.fillSelections, segmentsPerQuarter: 12 };
  const single = projectBreps(fixture.breps, { ...options, camera: fixture.camera }), top = projectBreps(fixture.breps, { ...options, view: 'top' }), four = projectFourViews(fixture.breps, options);
  assert.deepEqual(four.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  const bearingIndex = fixture.final.outputs.findIndex(output => output.id === 'b'); assert.ok(bearingIndex >= 0);
  const selected = projectBreps(fixture.breps, { camera: fixture.camera, segmentsPerQuarter: 12, fills: [{ bodyIndex: bearingIndex, color: '#dbeafe' }] });
  assert.deepEqual(selected.views.map(view => view.projection), single.views.map(view => view.projection));
  assert.ok(single.fillSelections);
  fixture.breps.forEach((body, bodyIndex) => { const receipt = single.fillSelections!.find(row => row.bodyIndex === bodyIndex); assert.ok(receipt); assert.equal(receipt.color, '#dbeafe'); assert.deepEqual([...receipt.faces].sort(), body.faces.map(face => face.id).sort()); });
  const expectedFaceIds = fixture.breps[bearingIndex].faces.map(face => face.id).sort();
  assert.ok(selected.fillSelections);
  assert.deepEqual(selected.fillSelections.map(selection => ({ bodyIndex: selection.bodyIndex, color: selection.color })), [{ bodyIndex: bearingIndex, color: '#dbeafe' }]);
  assert.deepEqual(selected.fillSelections.flatMap(selection => selection.faces).sort(), expectedFaceIds);
  const upperPoints = bearingCirclePoints(fixture, 0, 10, 80, [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2]);
  bearingLowerRimCoverage(fixture, single, 0);
  const restored = bearingCirclePoints(fixture, 1, 35, 28, [(Math.atan2(275, 420) + .5236293967630139) / 2]).map(witness => ({ ...witness, allowAggregateSmall: true }));
  const oldBack = [35 * Math.cos((-2.617996234664054 + Math.atan2(275, 420) - Math.PI) / 2), 35 * Math.sin((-2.617996234664054 + Math.atan2(275, 420) - Math.PI) / 2), 28];
  const lowerOwners = bearingCircleOwners(fixture, 1, 35, 28).map(row => row.edge.name ?? row.edge.id);
  assert.equal(single.views[0].projection.edges.filter(edge => lowerOwners.includes(edge.name)).some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false && curveContains(piece.curve, projected(single, oldBack)))), false);
  const lines = bearingLineWitnesses(fixture, single, 0, 10), H = Math.hypot(275, 420), U = [420 / H, 275 / H, 0];
  for (const output of [render, smallRender]) {
    await checkOutline(single, 0, output, [...lines, ...upperPoints, ...restored]);
    await checkOutline(top, 0, output, bearingTopWitnesses(fixture));
    for (const sign of [-1, 1]) {
      const cap = [sign * 15 * U[0], sign * 15 * U[1], 44], housing = [sign * 30 * U[0], sign * 30 * U[1], 48];
      await bearingMaterial(single, 0, output, cap, true, fixture, 2); await bearingMaterial(single, 0, output, housing, true, fixture, 1);
      await bearingMaterial(selected, 0, output, cap, true, fixture, 2); await bearingMaterial(selected, 0, output, housing, false, fixture, 1);
    }
    await bearingMaterial(selected, 0, output, [0, 0, 80], false, fixture, 0);
    for (const [bodyIndex, point] of [[0, [0, 0, 80]], [2, [15, 0, 44]], [1, [30, 0, 48]]] as const) await bearingMaterial(top, 0, output, point, true, fixture, bodyIndex);
    await bearingMaterial(top, 0, output, [37, 0, 80], false, fixture, null);
  }
  // Both rays start at genuine blue bearing cap material and end at an
  // opaque unselected foreground. White-at-an-unrelated-point cannot pass.
  const horizontal = Math.hypot(275, 420), Hray = [275 / horizontal, -420 / horizontal, 0], rise = 235 / horizontal;
  const opacityControls = [
    { removed: 'h', behind: [20 * Hray[0], 20 * Hray[1], 44], foreground: [(20 + 4 / rise) * Hray[0], (20 + 4 / rise) * Hray[1], 48], ownerIndex: 1 },
    { removed: 's', behind: [-20 * Hray[0], -20 * Hray[1], 44], foreground: [10 * Hray[0], 10 * Hray[1], 44 + 30 * rise], ownerIndex: 0 },
  ] as const;
  for (const control of opacityControls) {
    const behindOwner = bearingR20CapOwner(fixture, control.behind), depth = bearingSameCameraRay(single, control.behind, control.foreground);
    bearingMaterialSupport(fixture, single, 0, control.foreground, control.ownerIndex);
    bearingMaterialSupport(fixture, selected, 0, control.foreground, control.ownerIndex);
    const removedIndex = fixture.final.outputs.findIndex(output => output.id === control.removed); assert.ok(removedIndex >= 0);
    const negativeBreps = fixture.breps.filter((_, index) => index !== removedIndex), negativeBearingIndex = negativeBreps.indexOf(fixture.breps[bearingIndex]);
    assert.ok(negativeBearingIndex >= 0); assert.equal(negativeBreps.length, 2);
    assert.deepEqual(negativeBreps.map(body => fixture.final.outputs[fixture.breps.indexOf(body)].id), control.removed === 'h' ? ['s', 'b'] : ['h', 'b']);
    const negative = projectBreps(negativeBreps, { camera: fixture.camera, segmentsPerQuarter: 12, fills: [{ bodyIndex: negativeBearingIndex, color: '#dbeafe' }] });
    assert.ok(negative.fillSelections); assert.deepEqual(negative.fillSelections.map(row => ({ bodyIndex: row.bodyIndex, color: row.color })), [{ bodyIndex: negativeBearingIndex, color: '#dbeafe' }]);
    assert.deepEqual(negative.fillSelections.flatMap(row => row.faces).sort(), expectedFaceIds);
    if (control.removed === 'h') {
      assert.ok(control.behind[0] * single.views[0].projection.toward[0] + control.behind[1] * single.views[0].projection.toward[1] > 0);
      const shaftRadii = fixture.metadata.proof.outputs[0].geometry.faces.flatMap(face => face.carrier.kind === 'cylinder' ? [face.carrier.r] : face.cap ? [face.cap.high] : []);
      assert.ok(shaftRadii.length > 0 && Math.hypot(control.behind[0], control.behind[1]) > Math.max(...shaftRadii)); // Radius increases beyond every admitted shaft support.

    } else {
      const housingCaps = fixture.metadata.proof.outputs[1].geometry.faces.flatMap(face => face.cap ? [face.cap.z] : []), boreRadii = fixture.metadata.proof.outputs[1].geometry.faces.flatMap(face => face.carrier.kind === 'cylinder' && face.carrier.out === -1 ? [face.carrier.r] : []);
      assert.ok(housingCaps.length > 0 && boreRadii.length > 0);
      const atHousingTop = 20 - (Math.max(...housingCaps) - control.behind[2]) / rise;
      assert.ok(atHousingTop > 0 && atHousingTop < 20 && 20 < Math.min(...boreRadii)); // The entire intervening ray stays inside the admitted bore.

    }
    for (const output of [render, smallRender]) {
      // Same fixed behind world target for every document; each uses its own layout.
      await bearingMaterialPixels(single, 0, output, control.behind, true);
      await bearingMaterialPixels(selected, 0, output, control.behind, false);
      await bearingMaterialPixels(negative, 0, output, control.behind, true);
    }
    physicalEvidence.push({ kind: 'R20-opaque-unselected-foreground', behind: control.behind, behindNativeOwner: behindOwner, foreground: control.foreground, foregroundBodyId: fixture.final.outputs[control.ownerIndex].id, sameRayDepth: depth,
      fullSceneBodyIds: fixture.final.outputs.map(output => output.id), negativeRemoved: control.removed, negativeBearingIndex, expected: { primaryBlue: true, selectedBlueAbsent: true, selectedWhiteCPU: true, occluderRemovedBlue: true }, cliArtifactsAdded: false });
  }
  const fourRender = { width: 1000, height: 1000, padding: 40, hiddenLines: false } as const;
  await checkOutline(four, 1, fourRender, bearingTopWitnesses(fixture));
  for (const [bodyIndex, point] of [[0, [0, 0, 80]], [2, [15, 0, 44]], [1, [30, 0, 48]]] as const) await bearingMaterial(four, 1, fourRender, point, true, fixture, bodyIndex);
  await bearingMaterial(four, 1, fourRender, [37, 0, 80], false, fixture, null);
  // The ISO lower shaft differs from the custom camera: Z1..3 clears housing
  // before Z28. Z9..11 would be genuinely occluded in this default frame.
  for (const [index, lowerZ] of [[0, 10], [2, 10], [3, 2]]) await checkOutline(four, index, fourRender, bearingLineWitnesses(fixture, four, index, lowerZ));
  for (const index of [0, 2]) for (const point of bearingHiddenSideContracts(fixture, four, index)) await bearingMaterial(four, index, fourRender, point, true, fixture, 1);
  const isoAngles = Array.from({ length: 8 }, (_, k) => (k + .5) * Math.PI / 4);
  const sector = Array.from({ length: 9 }, (_, k) => -3 * Math.PI / 8 + k * Math.PI / 32);
  await checkOutline(four, 3, fourRender, [...bearingCirclePoints(fixture, 0, 10, 80, isoAngles), ...bearingCirclePoints(fixture, 1, 35, 48, sector), ...bearingCirclePoints(fixture, 1, 23.5, 48, sector), ...bearingCirclePoints(fixture, 1, 35, 28, [-5 * Math.PI / 8, -3 * Math.PI / 8, -Math.PI / 8, Math.PI / 8])]);
  bearingLowerRimCoverage(fixture, four, 3);
  const isoU = [Math.SQRT1_2, Math.SQRT1_2];
  for (const sign of [-1, 1]) {
    await bearingMaterial(four, 3, fourRender, [sign * 15 * isoU[0], sign * 15 * isoU[1], 44], true, fixture, 2);
    await bearingMaterial(four, 3, fourRender, [sign * 30 * isoU[0], sign * 30 * isoU[1], 48], true, fixture, 1);
  }
  assert.equal(JSON.stringify(fixture.breps), before);
  t.diagnostic(JSON.stringify({ kind: 'bearing-physical-owner-svg-cpu-receipts', physicalEvidence }));
});

function bearingCirclePoints(fixture: BearingFixture, bodyIndex: number, radius: number, z: number, angles: readonly number[]) {
  const owners = bearingCircleOwners(fixture, bodyIndex, radius, z);
  return angles.map(angle => ({ point: [radius * Math.cos(angle), radius * Math.sin(angle), z], nativeCircle: { radius, z }, owners: owners.filter(row => row.certificate.spans.some(span => { const t = (Math.sign(span.delta) * (angle - span.start) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI); return t <= Math.abs(span.delta) + 1e-12; })).map(row => row.edge.name ?? row.edge.id) }));
}
function bearingLowerRimCoverage(fixture: BearingFixture, document: ProjectionDocument, index: number) {
  const p = document.views[index].projection, native = bearingCircleOwners(fixture, 1, 35, 28), names = native.map(row => row.edge.name ?? row.edge.id), A = p.right, B = p.up;
  const det = A[0] * B[1] - A[1] * B[0]; assert.ok(Math.abs(det) > .01);
  const inverse = (q: readonly number[]) => [(B[1] * q[0] - A[1] * q[1]) / det, (-B[0] * q[0] + A[0] * q[1]) / det];
  const theta = Math.atan2(p.toward[0], -p.toward[1]);
  const ranges = p.edges.filter(edge => names.includes(edge.name)).flatMap(edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false).flatMap(piece => {
    const c = piece.curve; assert.equal(c.kind, 'arc'); assert.ok(c.kind === 'arc');
    const u = inverse(c.u), v = inverse(c.v); assert.ok(Math.abs(Math.hypot(...u) - 35) <= modelTolerance && Math.abs(Math.hypot(...v) - 35) <= modelTolerance);
    const sign = Math.sign(u[0] * v[1] - u[1] * v[0]), offset = Math.atan2(u[1], u[0]), ends = [offset + sign * c.t0, offset + sign * c.t1];
    return [-2, -1, 0, 1, 2].map(k => ({ lo: Math.min(...ends) + k * 2 * Math.PI, hi: Math.max(...ends) + k * 2 * Math.PI }));
  })).filter(row => row.hi >= theta - Math.PI && row.lo <= theta).sort((a, b) => a.lo - b.lo);
  let end = theta - Math.PI; for (const range of ranges) { assert.ok(range.lo <= end + modelTolerance / 35, 'Native lower front rim has an uncovered angular interval'); end = Math.max(end, range.hi); } assert.ok(end >= theta - modelTolerance / 35);
  for (const angle of [theta - Math.PI, theta]) {
    const point = [35 * Math.cos(angle), 35 * Math.sin(angle), 28], xy = [bearingDot(point, p.right), bearingDot(point, p.up)];
    const generators = p.edges.filter(edge => edge.cylinder && Math.abs(edge.cylinder.radius - 35) <= modelTolerance).flatMap(edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false && piece.curve.kind === 'line').map(piece => piece.curve));
    assert.ok(generators.some(line => line.kind === 'line' && Math.min(Math.hypot(line.a[0] - xy[0], line.a[1] - xy[1]), Math.hypot(line.b[0] - xy[0], line.b[1] - xy[1])) < 1e-7), 'Both actual lower generator/rim joins must remain continuous');
  }
}
function bearingHiddenSideContracts(fixture: BearingFixture, document: ProjectionDocument, index: number) {
  const foregroundPoints: number[][] = [];
  const p = document.views[index].projection; assert.ok(Math.abs(p.toward[2]) <= 1e-12);
  const U = [-p.toward[1], p.toward[0], 0], housing = fixture.metadata.proof.outputs[1].geometry;
  assert.ok(housing.angularCoverage.some(row => row.key === 'h-cylinder-35' && Math.abs(row.total - 2 * Math.PI) <= 1e-12));
  // Entire bearing lies inside R23.5/Z30..44; housing's front material
  // wall lies at least35-23.5=11.5mm nearer at every transverse coordinate.
  // The whole shaft groove/wall region is within R10/Z44.2..45.5, with
  // at least35-10=25mm foreground clearance. No torus-fit assumption is used.
  for (const [bodyIndex, families] of [[2, null], [0, ['s.groove1', 's.groovewall1.1', 's.groovewall1.2']]] as const) {
    const body = fixture.breps[bodyIndex], admitted = fixture.metadata.proof.outputs[bodyIndex].geometry.faces.filter(face => families === null || families.some(family => family === face.family));
    assert.ok(admitted.length > 0);
    const ids = new Set(admitted.map(face => face.id)), faceKeys = admitted.map(face => face.key);
    const edgeKeys = body.edges.filter(edge => body.faces.some(face => ids.has(face.id) && face.loops.some(loop => body.coedges.some(use => use.loop === loop && use.edge === edge.id)))).map(edge => edge.name ?? edge.id);
    // Exact documented HLR identities: native key, optional native~sil, or
    // actual admitted face key followed by ~sil and its decimal chain index.
    const owned = p.edges.filter(edge => edgeKeys.some(key => edge.name === key || edge.name === key + '~sil') || faceKeys.some(key => edge.name.startsWith(key + '~sil') && /^\d+$/.test(edge.name.slice((key + '~sil').length))));
    assert.equal(owned.some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false)), false, 'Opaque housing must hide all admitted bearing/groove source ink');
  }
  for (const [bodyIndex, family, radius, z0, z1] of [[2, 'b.outside', 23.5, 36, 38], [0, 's.groove1', 9.5, 44.6, 45.1]] as const) {
    const faces = fixture.metadata.proof.outputs[bodyIndex].geometry.faces.filter(face => face.family === family); assert.ok(faces.length > 0);
    const keys = faces.map(face => face.key), depth = Math.sqrt(35 ** 2 - radius ** 2); assert.ok(depth > 25);
    for (const sign of [-1, 1]) for (let k = 0; k <= 8; k++) {
      const z = z0 + (z1 - z0) * k / 8, point = [sign * radius * U[0], sign * radius * U[1], z];
      const hit = point.map((value, axis) => value + depth * p.toward[axis]);
      if (k === 4) foregroundPoints.push(hit);
      assert.ok(Math.abs(Math.hypot(hit[0], hit[1]) - 35) <= modelTolerance && hit[2] > 28 && hit[2] < 48);
      const xy = [bearingDot(point, p.right), bearingDot(point, p.up)];
      const sourceEdges = p.edges.filter(edge => edge.cylinder && keys.includes(edge.cylinder.face));
      assert.equal(sourceEdges.some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false && curveContains(piece.curve, xy))), false, 'Housing must hide the actual bearing/groove source span');
      // Suppressed candidates need not produce hidden ink. Native foreground
      // support and absence of visible source-owned spans are the contract.
    }
  }
  return foregroundPoints;
}

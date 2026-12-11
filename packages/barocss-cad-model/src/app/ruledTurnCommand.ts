import { buildProfileLoop, CadNumericPolicy, ExtrudedProfileLimits, queryScrewAxisClearance } from '@barocss/cad';
import { withNode } from '../doc/graph';
import type { SketchNode, StudioDoc } from '../doc/types';
import type { Vec3 } from '../engine/mesh';
import { refusal } from '../engine/refusal';
import { add, cross, dot, len, scale, sub, unit } from '../engine/vec3';
import type { SketchPlane } from '../sketch/plane';
import { resolveSketchDims } from '../sketch/reopen';
import type { Command, Ctx, Field, HandleSpec, Values } from './commands';
import { planeOf } from './profiles';
import { resolveSketchPlaneRef } from './resolveSketchPlaneRef';
import { rectangularAxisClearance, rotateTurnCorners, rotateTurnPoints, triangleTurnCentre } from './smoothLoftTurn';
import { isLineArcSource, lineArcGeometry, nativeLineArcScrew, nativeLineArcTurn, rotateLineArcSegments } from './lineArcScrew';

const maximumAngle = 450;
const selectRectangle = 'Select one standalone rectangular sketch without holes or separate regions.';
const selectSmoothProfile = 'Select one standalone rectangle, straight triangle or closed line-and-arc sketch without holes or separate regions.';
const TURN_FIELDS: readonly Field[] = [
  { key: 'height', label: 'Height', kind: 'mm', min: 0, max: CadNumericPolicy.coordinateAbs },
  { key: 'angle', label: 'Turn angle', kind: 'deg', min: -maximumAngle, max: maximumAngle },
];
const TURN_DEFAULTS: Values = { height: 40, angle: 360 };
const SMOOTH_SCREW_FIELDS: readonly Field[] = [
  { key: 'axisX', label: 'Axis X', kind: 'mm', min: -CadNumericPolicy.coordinateAbs, max: CadNumericPolicy.coordinateAbs },
  { key: 'axisY', label: 'Axis Y', kind: 'mm', min: -CadNumericPolicy.coordinateAbs, max: CadNumericPolicy.coordinateAbs },
  { key: 'pitch', label: 'Pitch per revolution', kind: 'mm', min: 0, max: CadNumericPolicy.coordinateAbs },
  { key: 'angle', label: 'Turn angle', kind: 'deg', min: -maximumAngle, max: maximumAngle },
];
const SMOOTH_SCREW_DEFAULTS: Values = { axisX: 0, axisY: 0, pitch: 40, angle: 360 };
const OK = { ok: true as const };
type TurnProfile = Extract<SketchNode, { profile: 'rectangle' | 'polygon' }>;
type ScrewProfile = TurnProfile | Extract<SketchNode, { profile: 'loop' }>;
type Point = [number, number];

function turnSource({ doc, selection }: Ctx, smooth: boolean, allowConvexPolygons = false): { index: number; sketch: ScrewProfile; plane: SketchPlane } | undefined {
  const [index, ...others] = selection.sketches ?? [];
  const sketch = doc.nodes[index];
  if (others.length || selection.bodies.length || selection.faces.length || selection.edges.length || selection.profileRegions
    || selection.vertices?.length
    || sketch?.kind !== 'sketch' || sketch.suppressed || sketch.on
    || sketch.association || sketch.pocketFloor || sketch.holes?.length || sketch.regions?.length) return;
  const lineArc = smooth && isLineArcSource(sketch);
  if (!lineArc && sketch.profile !== 'rectangle' && (!smooth || sketch.profile !== 'polygon'
    || (sketch.points.length !== 3 && (!allowConvexPolygons || sketch.points.length < 4 || sketch.points.length > ExtrudedProfileLimits.segments))
    || sketch.construction?.length || sketch.outline?.bulges?.some(Boolean) || sketch.outline?.circles?.length
    || sketch.outline?.spline || sketch.outline?.ellipse)) return;
  const stored = planeOf(resolveSketchPlaneRef(doc, sketch));
  if (sketch.profile !== 'rectangle' && !stored.origin.every(Number.isFinite)) return;
  const normalLength = len(stored.normal), xLength = len(stored.xAxis);
  if (!Number.isFinite(normalLength) || !Number.isFinite(xLength) || normalLength <= 1e-12 || xLength <= 1e-12) return;
  // Saved sketch directions can carry scale. The native sketch frame uses unit axes.
  const normal = unit(stored.normal), x = unit(stored.xAxis), projection = dot(normal, x);
  if (Math.abs(projection) > 1e-9) return;
  const plane = { origin: stored.origin, normal, xAxis: unit(sub(x, scale(normal, projection))) };
  return { index, sketch: sketch as ScrewProfile, plane };
}

function straightCorners(sketch: Extract<SketchNode, { profile: 'polygon' }>, reason: string): Point[] {
  const points = sketch.points as Point[];
  if (points.some(point => !point.every(Number.isFinite))
    || (sketch.outline && (sketch.outline.points.length !== points.length
      || sketch.outline.points.some((point, i) => point.some((value, j) => value !== points[i][j])))))
    throw refusal('VALUE', reason);
  return points;
}

function triangleCorners(sketch: Extract<SketchNode, { profile: 'polygon' }>): Point[] {
  const points = straightCorners(sketch, 'Use three finite straight corners that match the sketch outline.');
  const [a, b, c] = points;
  const u: Point = [b[0] - a[0], b[1] - a[1]], v: Point = [c[0] - a[0], c[1] - a[1]];
  const span = Math.max(Math.hypot(...u), Math.hypot(...v), Math.hypot(c[0] - b[0], c[1] - b[1]));
  const tol = Math.max(CadNumericPolicy.linearTolerance, CadNumericPolicy.relativeLinearTolerance * span);
  if (Math.abs(u[0] * v[1] - u[1] * v[0]) <= tol * span)
    throw refusal('VALUE', 'Use a triangle with three distinct corners and positive area.');
  return points;
}

function rectangleCorners(sketch: Extract<SketchNode, { profile: 'rectangle' }>): Point[] {
  const min: Point = [Number(sketch.min[0]), Number(sketch.min[1])];
  const max: Point = [Number(sketch.max[0]), Number(sketch.max[1])];
  if (![...min, ...max].every(Number.isFinite) || max[0] <= min[0] || max[1] <= min[1])
    throw refusal('VALUE', 'Use a rectangle with positive width and depth.');
  return [min, [max[0], min[1]], max, [min[0], max[1]]];
}

function smoothLoft(doc: StudioDoc, index: number, plane: SketchPlane, corners: Point[], centre: Point | undefined,
  height: number, angle: number): StudioDoc {
  const spans = Math.max(6, Math.ceil(Math.abs(angle) / 30)), sections = [];
  for (let station = 0; station <= spans; station++) {
    const fraction = station / spans;
    const radians = angle * fraction * (Math.PI / 180);
    const points = station === 0 ? corners : centre ? rotateTurnPoints(corners, centre, radians) : rotateTurnCorners(corners, radians);
    sections.push({ sketch: doc.nodes.length, z: height * fraction });
    doc = withNode(doc, { kind: 'sketch', profile: 'loop', segments: points.map(start => ({ kind: 'line', start })), plane });
  }
  return withNode(doc, { kind: 'loft', sections, from: [index], smooth: true });
}

function smoothLineArcTurn(doc: StudioDoc, index: number, plane: SketchPlane,
  sketch: Extract<SketchNode, { profile: 'loop' }>, height: number, angle: number): StudioDoc {
  if (angle === 0) throw refusal('VALUE', 'Enter a nonzero Turn angle from −450° to +450°.');
  const segments = lineArcGeometry(sketch);
  if (!segments) throw refusal('VALUE', 'Use one finite closed line and circular arc within the model range.');
  const profile = buildProfileLoop(segments), pivot = profile.centroid;
  const arc = profile.segments.find(segment => segment.kind === 'arc');
  if (arc?.kind !== 'arc') throw refusal('VALUE', 'Use one closed circular segment.');
  const reach = Math.hypot(arc.center[0] - pivot[0], arc.center[1] - pivot[1]) + arc.radius;
  if (pivot.some(value => !Number.isFinite(value) || Math.abs(value) + reach > CadNumericPolicy.coordinateAbs)
    || plane.origin.length !== 3 || plane.origin.some(value => !Number.isFinite(value) || Math.abs(value) > CadNumericPolicy.coordinateAbs))
    throw refusal('VALUE', 'Place the complete turning profile and its frame within the finite model range.');
  const spans = Math.max(6, Math.ceil(Math.abs(angle) / 30));
  const rows = Array.from({ length: spans + 1 }, (_, station) => station === 0 ? segments
    : rotateLineArcSegments(segments, angle * (station / spans) * (Math.PI / 180), pivot));
  const heights = rows.map((_, station) => height * (station / spans));
  if (!nativeLineArcTurn(rows, heights))
    throw refusal('VALUE', 'The circular-segment Turn could not be certified about its fixed area centroid.');
  const sections = rows.map((segments, station) => {
    const sketch = doc.nodes.length;
    doc = withNode(doc, { kind: 'sketch', profile: 'loop', segments, plane });
    return { sketch, z: heights[station] };
  });
  return withNode(doc, { kind: 'loft', sections, from: [index], smooth: true });
}

function turnCommand(smooth: boolean): Command {
  const chooseSource = smooth ? selectSmoothProfile : selectRectangle;
  return {
    id: smooth ? 'smooth-turn' : 'ruled-turn', label: smooth ? 'Smooth Turn' : 'Ruled Turn',
    icon: 'cad-loft', group: 'create', keywords: 'loft twist rotate sections',
    hint: smooth ? 'Create a smooth Loft from one rectangle, straight triangle or circular segment.' : 'Create a ruled Loft from rotated copies of one rectangular sketch.',
    available: ctx => turnSource(ctx, smooth) ? OK : { ok: false, reason: chooseSource },
    fields: () => TURN_FIELDS,
    defaults: () => TURN_DEFAULTS,
    handles: (ctx, v): HandleSpec[] => {
      const source = turnSource(ctx, smooth);
      if (!source) return [];
      const { plane } = source;
      const nrm = plane.normal, xAx = plane.xAxis, yAx = cross(nrm, xAx);
      const height = Math.max(0.5, Number(v.height) || 40);
      const angle = Number(v.angle) || 0;
      const rad = angle * Math.PI / 180;
      const cs = Math.cos(rad), sn = Math.sin(rad);
      const dir: Vec3 = [xAx[0] * cs + yAx[0] * sn, xAx[1] * cs + yAx[1] * sn, xAx[2] * cs + yAx[2] * sn];
      const tan: Vec3 = [-xAx[0] * sn + yAx[0] * cs, -xAx[1] * sn + yAx[1] * cs, -xAx[2] * sn + yAx[2] * cs];
      const top = add(plane.origin, scale(nrm, height));
      const arcR = 20;
      const arcFrom = add(top, scale(xAx, arcR));
      return [
        { key: 'height', at: top, dir: nrm, min: 0.5, max: CadNumericPolicy.coordinateAbs, step: 1 },
        { key: 'angle', at: add(top, scale(dir, arcR)), dir: tan, min: -maximumAngle, max: maximumAngle, step: 5, arc: { centre: top, axis: nrm, from: arcFrom } },
      ];
    },
    build: (ctx, { height, angle }) => {
      const source = turnSource(ctx, smooth);
      if (!source) throw refusal('VALUE', chooseSource);
      if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0 || height > CadNumericPolicy.coordinateAbs)
        throw refusal('VALUE', `Enter a Height above 0 and at most ${CadNumericPolicy.coordinateAbs} mm.`);
      if (typeof angle !== 'number' || !Number.isFinite(angle) || Math.abs(angle) > maximumAngle)
        throw refusal('VALUE', `Enter a Turn angle from −${maximumAngle}° to ${maximumAngle}°.`);

      // Like an ordinary Loft, this snapshots the current sketch dimensions in its own section copies.
      const sketch = resolveSketchDims(source.sketch, ctx.doc.parameters) as ScrewProfile;
      if (sketch.profile === 'loop') return smoothLineArcTurn(ctx.doc, source.index, source.plane, sketch, height, angle);
      const corners = sketch.profile === 'rectangle' ? rectangleCorners(sketch) : triangleCorners(sketch);
      const [min, , max] = corners;
      const centre = sketch.profile === 'polygon' ? triangleTurnCentre(corners) : undefined;
      const { plane } = source;
      if (smooth) return smoothLoft(ctx.doc, source.index, plane, corners, centre, height, angle);
      const yAxis = cross(plane.normal, plane.xAxis);
      const spans = Math.max(1, Math.ceil(Math.abs(angle) / 90));
      const sections = [], controlPoints: Vec3[] = [];
      let doc = ctx.doc;
      for (let station = 0; station <= spans; station++) {
        const fraction = station / spans, z = height * fraction;
        const radians = angle * fraction * (Math.PI / 180);
        const points = station === 0 ? corners : rotateTurnCorners(corners, radians);
        const [u, v] = points[0];
        const point = add(plane.origin, add(scale(plane.xAxis, u), scale(yAxis, v)));
        controlPoints.push(add(point, scale(plane.normal, z)));
        sections.push({ sketch: doc.nodes.length, z });
        doc = withNode(doc, station === 0
          ? { kind: 'sketch', profile: 'rectangle', min, max, plane }
          : { kind: 'sketch', profile: 'loop', segments: points.map(start => ({ kind: 'line', start })), plane });
      }
      const loft = { kind: 'loft' as const, sections, from: [source.index] };
      const knots = [0, ...sections.map((_, index) => index), spans];
      return withNode(doc, { ...loft, guide: { kind: 'nurbs', degree: 1, knots, controlPoints } });
    },
  };
}

export const ruledTurnCommand = turnCommand(false);
export const smoothTurnCommand = turnCommand(true);

const selectScrewProfile = 'Select one standalone straight convex profile or a closed line-and-arc profile without holes.';

function screwSource(ctx: Ctx) {
  const source = turnSource(ctx, true, true);
  const sketch = source?.sketch;
  if (!source || !sketch || sketch.construction?.length
    || sketch.outline?.bulges?.some(Boolean) || sketch.outline?.circles?.length
    || sketch.outline?.spline || sketch.outline?.ellipse || !source.plane.origin.every(Number.isFinite)) return;
  return source;
}

export const smoothScrewCommand: Command = {
  id: 'smooth-screw', label: 'Smooth Screw', icon: 'cad-loft', group: 'create', keywords: 'screw helix helical pitch external axis',
  hint: 'Rotate one straight convex or circular-segment outline about an external axis normal to its plane.',
  available: ctx => screwSource(ctx) ? OK : { ok: false, reason: selectScrewProfile },
  fields: () => SMOOTH_SCREW_FIELDS,
  defaults: () => SMOOTH_SCREW_DEFAULTS,
  handles: (ctx, v): HandleSpec[] => {
    const source = screwSource(ctx);
    if (!source) return [];
    const { plane } = source;
    const nrm = plane.normal, xAx = plane.xAxis, yAx = cross(nrm, xAx);
    const axisX = Number(v.axisX) || 0, axisY = Number(v.axisY) || 0;
    const pitch = Math.max(1, Number(v.pitch) || 40);
    const angle = Number(v.angle) || 0;
    const height = Math.max(1, Math.abs(angle) / 360 * pitch);
    const base = add(plane.origin, add(scale(xAx, axisX), scale(yAx, axisY)));
    const top = add(base, scale(nrm, height));
    const rad = angle * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad);
    const dir: Vec3 = [xAx[0] * cs + yAx[0] * sn, xAx[1] * cs + yAx[1] * sn, xAx[2] * cs + yAx[2] * sn];
    const tan: Vec3 = [-xAx[0] * sn + yAx[0] * cs, -xAx[1] * sn + yAx[1] * cs, -xAx[2] * sn + yAx[2] * cs];
    const arcR = 20;
    const arcFrom = add(top, scale(xAx, arcR));
    return [
      { key: 'pitch', at: top, dir: nrm, min: 1, max: CadNumericPolicy.coordinateAbs, step: 1 },
      { key: 'angle', at: add(top, scale(dir, arcR)), dir: tan, min: -maximumAngle, max: maximumAngle, step: 5, arc: { centre: top, axis: nrm, from: arcFrom } },
    ];
  },
  build: (ctx, { axisX, axisY, pitch, angle }) => {
    const source = screwSource(ctx);
    if (!source) throw refusal('VALUE', selectScrewProfile);
    const limit = CadNumericPolicy.coordinateAbs;
    if (typeof axisX !== 'number' || typeof axisY !== 'number' || !Number.isFinite(axisX) || !Number.isFinite(axisY)
      || Math.abs(axisX) > limit || Math.abs(axisY) > limit)
      throw refusal('VALUE', 'Enter finite Axis X and Axis Y coordinates within the model range.');
    if (typeof pitch !== 'number' || !Number.isFinite(pitch) || pitch <= 0 || pitch > limit)
      throw refusal('VALUE', 'Enter a positive pitch within the model range.');
    if (typeof angle !== 'number' || !Number.isFinite(angle) || angle === 0 || Math.abs(angle) > maximumAngle)
      throw refusal('VALUE', 'Enter a nonzero Turn angle from −450° to +450°.');
    const height = Math.abs(angle) / 360 * pitch;
    if (height <= CadNumericPolicy.linearTolerance || height > limit)
      throw refusal('VALUE', 'Pitch and Turn angle must give an axial height within the model range.');
    const sketch = resolveSketchDims(source.sketch, ctx.doc.parameters) as ScrewProfile;
    if (sketch.profile === 'loop') {
      const segments = lineArcGeometry(sketch);
      if (!segments) throw refusal('VALUE', 'Use one finite closed line and circular arc within the model range.');
      const local = segments.map(segment => segment.kind === 'line'
        ? { ...segment, start: [segment.start[0] - axisX, segment.start[1] - axisY] as Point }
        : { ...segment, start: [segment.start[0] - axisX, segment.start[1] - axisY] as Point,
          center: [segment.center[0] - axisX, segment.center[1] - axisY] as Point });
      const arc = buildProfileLoop(local).segments.find(segment => segment.kind === 'arc');
      if (arc?.kind !== 'arc' || Math.hypot(...arc.center) + arc.radius > limit)
        throw refusal('VALUE', 'Move the Screw axis closer to the complete circular profile.');
      const { plane } = source, yAxis = cross(plane.normal, plane.xAxis);
      const origin = add(plane.origin, add(scale(plane.xAxis, axisX), scale(yAxis, axisY)));
      if (origin.length !== 3 || origin.some(value => !Number.isFinite(value) || Math.abs(value) > limit))
        throw refusal('VALUE', 'Place the Screw frame within the finite model range.');
      const spans = Math.max(6, Math.ceil(Math.abs(angle) / 30));
      const rows = Array.from({ length: spans + 1 }, (_, station) => station === 0 ? local
        : rotateLineArcSegments(local, angle * (station / spans) * (Math.PI / 180)));
      const heights = rows.map((_, station) => height * (station / spans));
      if (!nativeLineArcScrew(rows, heights)) {
        if (Math.hypot(...arc.center) <= arc.radius)
          throw refusal('VALUE', 'Place the Screw axis outside the complete supporting disc.');
        throw refusal('VALUE', 'The circular-segment Screw could not be certified. Use consistent circle geometry, clear disc separation and a measurable signed rotation.');
      }
      let doc = ctx.doc;
      const sections = rows.map((segments, station) => {
        const sketch = doc.nodes.length;
        doc = withNode(doc, { kind: 'sketch', profile: 'loop', segments, plane: { ...plane, origin } });
        return { sketch, z: heights[station] };
      });
      return withNode(doc, { kind: 'loft', sections, from: [source.index], smooth: true });
    }
    const triangular = sketch.profile === 'polygon' && sketch.points.length === 3;
    const corners = sketch.profile === 'rectangle' ? rectangleCorners(sketch)
      : triangular ? triangleCorners(sketch) : straightCorners(sketch, 'Use finite straight corners that match the sketch outline.');
    const local = corners.map(([x, y]): Point => [x - axisX, y - axisY]);
    if (sketch.profile === 'rectangle') {
      if (rectangularAxisClearance(corners[0], corners[2], [axisX, axisY]) <= CadNumericPolicy.linearTolerance)
        throw refusal('VALUE', 'Place the Screw axis outside the rectangle.');
    } else if (triangular) {
      if (!queryScrewAxisClearance(local, 'triangle').clears) throw refusal('VALUE', 'Place the Screw axis outside the triangle with clearance.');
    } else if (!queryScrewAxisClearance(local, 'convex-polygon').clears) {
      throw refusal('VALUE', 'Use a strictly convex polygon and place the Screw axis outside it with clearance.');
    }
    if (local.some(point => Math.hypot(...point) > limit))
      throw refusal('VALUE', 'Move the Screw axis closer to the profile.');
    const { plane } = source, yAxis = cross(plane.normal, plane.xAxis);
    const origin = add(plane.origin, add(scale(plane.xAxis, axisX), scale(yAxis, axisY)));
    return smoothLoft(ctx.doc, source.index, { ...plane, origin }, local, [0, 0], height, angle);
  },
};

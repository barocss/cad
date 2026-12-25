import { buildProfileLoop, ExtrudedProfileLimits, isExtrudedProfileError } from '@barocss/cad';
import { circleRelation } from './loops';
import { arcOf, outlineSegments, type P2 } from './profile';
import { checkEdit, hvOf, solveShape, type Polygon } from './rules';
import { settleShape } from './settle';
import { edgeAngle } from './terms';
import { arcMeetsOtherOutline, sideMeetsOtherOutline } from './trim';

const tolerance = 2e-6;
const distance = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const vector = (a: P2, b: P2): P2 => [b[0] - a[0], b[1] - a[1]];
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: P2, b: P2) => a[0] * b[1] - a[1] * b[0];
const finitePoint = (p: P2) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
type Fillet = { radius: number; corner: P2; incoming: P2; outgoing: P2; turn: number; setbackPerRadius: number };

const ERR_SELECT_SAVED_FILLETS = { error: 'Select saved Fillets between constrained straight lines.' } as const;
const ERR_SELECT_ONE_FILLET = { error: 'Select a saved Fillet between constrained straight lines.' } as const;
const ERR_MIN_FILLET_RADIUS = { error: `Enter a finite radius of at least ${ExtrudedProfileLimits.minimumRadiusMM} mm.` } as const;
const ERR_FILLET_SATISFY_CONSTRAINTS = { error: 'The saved sketch must satisfy its current constraints before editing the Fillet.' } as const;
const ERR_FILLET_MOVE_ANCHOR = { error: 'This Fillet would move the sketch anchor.' } as const;
const ERR_FILLET_COLLAPSE_OR_CROSS = { error: 'The Fillet radius would collapse, touch or cross an edge.' } as const;
const ERR_FILLET_NOT_SETTLED = { error: 'The Fillet could not be settled.' } as const;
const ERR_FILLET_MOVE_OTHER = { error: 'The Fillet would move other sketch geometry or change its local solution.' } as const;
const ERR_FILLET_CHANGE_CIRCLE = { error: 'The Fillet would change a circle or its region.' } as const;
const ERR_FILLET_SETTLED_CROSS = { error: 'The settled Fillet would cross an edge or reverse the outline.' } as const;

function inspect(source: Polygon, edge: number): Fillet | undefined {
  const n = source.points.length;
  if (!source.closed || source.pending || source.construction || n < 4 || !Number.isInteger(edge) || edge < 0 || edge >= n
    || source.spline || source.ellipse || source.points.some(p => !finitePoint(p))
    || !source.bulges || source.bulges.length !== n || source.bulges.some(b => !Number.isFinite(b))
    || (source.beziers && source.beziers.length !== n)) return;
  if (source.ids && (source.ids.length !== n || new Set(source.ids.filter(Boolean)).size !== source.ids.filter(Boolean).length)) return;
  const prev = (edge - 1 + n) % n, next = (edge + 1) % n;
  const radius = source.radii?.[edge], bulge = source.bulges[edge];
  if (!Number.isFinite(radius) || !(radius! >= ExtrudedProfileLimits.minimumRadiusMM)
    || !bulge || !(Math.abs(bulge) < 1) || source.bulges[prev] || source.bulges[next]
    || source.beziers?.[prev] || source.beziers?.[edge] || source.beziers?.[next]
    || !source.tangents?.includes(edge) || !source.tangents.includes(next)) return;
  const hv = hvOf(source);
  const orthogonal = (hv.h.includes(prev) && hv.v.includes(next)) || (hv.v.includes(prev) && hv.h.includes(next))
    || source.rules?.some(rule => rule.kind === 'perpendicular'
      && ((rule.a === prev && rule.b === next) || (rule.a === next && rule.b === prev)));
  const angleRule = !orthogonal && source.rules?.some(rule => rule.kind === 'angle'
    && ((rule.a === prev && rule.b === next) || (rule.a === next && rule.b === prev))
    && Number.isFinite(rule.value) && rule.value > 0 && rule.value < 180
    && Math.abs(edgeAngle(source.points, rule.a, rule.b).degrees - rule.value) * Math.PI / 180 <= 1e-6);
  if (!orthogonal && !angleRule) return;
  const a = source.points[edge], b = source.points[next];
  const u = vector(source.points[prev], a), v = vector(b, source.points[(next + 1) % n]);
  const lu = Math.hypot(...u), lv = Math.hypot(...v);
  if (Math.min(lu, lv) < ExtrudedProfileLimits.minimumLengthMM) return;
  const incoming: P2 = [u[0] / lu, u[1] / lu], outgoing: P2 = [v[0] / lv, v[1] / lv];
  const sine = cross(incoming, outgoing), cosine = dot(incoming, outgoing);
  if (orthogonal ? Math.abs(cosine) > 1e-6 : Math.abs(sine) <= 1e-6) return;
  // Keep the established orthogonal branch exact; oblique contacts use the traveled turn.
  const sweep = orthogonal ? Math.PI / 2 : Math.abs(Math.atan2(sine, cosine));
  const setbackPerRadius = orthogonal ? 1 : Math.tan(sweep / 2), contact = radius! * setbackPerRadius;
  const along = cross(vector(a, b), outgoing) / sine;
  const corner: P2 = [a[0] + incoming[0] * along, a[1] + incoming[1] * along];
  const arc = arcOf(a, b, bulge), turn = Math.sign(sine);
  if (!finitePoint(corner) || turn !== Math.sign(bulge)
    || dot(vector(a, corner), incoming) <= tolerance || dot(vector(corner, b), outgoing) <= tolerance
    || Math.abs(distance(a, corner) - contact) > tolerance || Math.abs(distance(b, corner) - contact) > tolerance
    || Math.abs(arc.radius - radius!) > tolerance || Math.abs(Math.abs(arc.sweep) - sweep) > 1e-6
    || Math.abs(dot(vector(a, arc.center), incoming)) > tolerance
    || Math.abs(dot(vector(b, arc.center), outgoing)) > tolerance) return;
  return { radius: radius!, corner, incoming, outgoing, turn, setbackPerRadius };
}

/** Discover a saved radius-locked Fillet tangent to two orthogonal or explicitly angle-constrained straight carriers. */
export function savedFilletRadius(source: Polygon, edge: number): number | undefined {
  return inspect(source, edge)?.radius;
}

/** Resize saved Fillets together without exposing any intermediate sketch. */
export function editFilletRadii(source: Polygon, edges: readonly number[], value: number): { shape: Polygon } | { error: string } {
  const selected: { edge: number; radius: number }[] = [];
  for (const edge of new Set(edges)) {
    const radius = savedFilletRadius(source, edge);
    if (radius === undefined) return ERR_SELECT_SAVED_FILLETS;
    selected.push({ edge, radius });
  }
  if (!selected.length) return ERR_SELECT_SAVED_FILLETS;
  // Shrink larger radii before growing smaller ones on a shared carrier. Equal radii retain selection order.
  selected.sort((a, b) => b.radius - a.radius);
  let shape = source;
  for (const { edge } of selected) {
    const result = editFilletRadius(shape, edge, value);
    if ('error' in result) return result;
    shape = result.shape;
  }
  return { shape };
}

/** Resize one saved Fillet while retaining its carriers and every other sketch element. */
export function editFilletRadius(source: Polygon, edge: number, value: number): { shape: Polygon } | { error: string } {
  const plan = inspect(source, edge);
  if (!plan) return ERR_SELECT_ONE_FILLET;
  if (!Number.isFinite(value) || value < ExtrudedProfileLimits.minimumRadiusMM)
    return ERR_MIN_FILLET_RADIUS;
  if (value === plan.radius) return { shape: source };
  const previous = solveShape(source);
  if (!previous.ok || previous.points.some((p, i) => distance(p, source.points[i]) > tolerance)
    || source.bulges?.some((b, i) => Math.abs(b - previous.bulges[i]) > 1e-9)
    || source.circles?.some((circle, i) => !previous.circles[i] || distance(circle.c, previous.circles[i]) > tolerance))
    return ERR_FILLET_SATISFY_CONSTRAINTS;
  const n = source.points.length, next = (edge + 1) % n, prev = (edge - 1 + n) % n;
  const points = source.points.map(p => [...p] as P2);
  const contact = value * plan.setbackPerRadius;
  points[edge] = [plan.corner[0] - plan.incoming[0] * contact, plan.corner[1] - plan.incoming[1] * contact];
  points[next] = [plan.corner[0] + plan.outgoing[0] * contact, plan.corner[1] + plan.outgoing[1] * contact];
  // Point zero is the implicit sketch anchor, including either endpoint of a wraparound arc.
  if (distance(points[0], source.points[0]) > tolerance) return ERR_FILLET_MOVE_ANCHOR;
  const candidate: Polygon = { ...source, points, hv: hvOf(source), radii: { ...source.radii, [edge]: value } };
  const original = loop(source), built = loop(candidate);
  const validOutline = (shape: Polygon) => keepsDirections(source, shape)
    && !arcMeetsOtherOutline(shape, edge) && !sideMeetsOtherOutline(shape, prev) && !sideMeetsOtherOutline(shape, next);
  if (!original || !built || built.reversed !== original.reversed || !validOutline(candidate))
    return ERR_FILLET_COLLAPSE_OR_CROSS;
  const edited = checkEdit(candidate, source, 'Fillet');
  if (!edited.ok) return { error: edited.reason };
  const settled = settleShape(edited.shape, source);
  if (settled.error || settled.shape?.kind !== 'polygon') return settled.error ? { error: settled.error } : ERR_FILLET_NOT_SETTLED;
  const shape = settled.shape, actual = inspect(shape, edge);
  if (!actual || Math.abs(actual.radius - value) > tolerance || actual.turn !== plan.turn
    || distance(actual.corner, plan.corner) > tolerance || !validOutline(shape)
    || shape.points.some((p, i) => distance(p, candidate.points[i]) > tolerance)
    || source.bulges?.some((b, i) => Math.abs(b - (shape.bulges?.[i] ?? 0)) > 1e-9))
    return ERR_FILLET_MOVE_OTHER;
  if (source.circles?.some((circle, i) => !shape.circles?.[i]
    || distance(circle.c, shape.circles[i].c) > tolerance || circle.r !== shape.circles[i].r
    || circleRelation(source, circle) !== circleRelation(shape, shape.circles[i])))
    return ERR_FILLET_CHANGE_CIRCLE;
  const finalLoop = loop(shape);
  if (!finalLoop || finalLoop.reversed !== original.reversed)
    return ERR_FILLET_SETTLED_CROSS;
  return { shape };
}

function keepsDirections(source: Polygon, shape: Polygon): boolean {
  return shape.points.every((p, i) => {
    const next = (i + 1) % shape.points.length;
    const before = vector(source.points[i], source.points[next]), after = vector(p, shape.points[next]);
    return Math.hypot(...after) >= ExtrudedProfileLimits.minimumLengthMM && dot(before, after) > 0;
  });
}

function loop(shape: Polygon) {
  try { return buildProfileLoop(outlineSegments(shape.points, shape.bulges), { maximumSegments: 1024 }); }
  catch (cause) {
    if (!isExtrudedProfileError(cause)) throw cause;
    return null;
  }
}

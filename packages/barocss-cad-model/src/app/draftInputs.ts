import { faceGeometry, type Brep } from '@barocss/cad';
import type { Ctx, Field, Values } from './commands';
import { partBreps } from '../engine/evaluate';
import type { BodyRef, StudioDoc } from '../doc/types';
import { featureId } from '../doc/ids';
import { refusal } from '../engine/refusal';

const pulls = ['z', '-z', 'x', '-x', 'y', '-y'] as const;
export type DraftPull = typeof pulls[number];
export type DraftPullVector = readonly [number, number, number];
export type DraftPullValue = DraftPull | DraftPullVector;
export const draftLabel = (pull: DraftPull): string =>
  (pull.startsWith('-') ? '−' : '+') + pull.slice(-1).toUpperCase();
export const isDraftPull = (value: unknown): value is DraftPull => pulls.some(pull => pull === value);
export const isDraftPullVector = (value: unknown): value is DraftPullVector =>
  Array.isArray(value) && value.length === 3
  && value.every(v => typeof v === 'number' && Number.isFinite(v))
  && Math.hypot(value[0], value[1], value[2]) > 1e-12;
export const encodeDraftPullVector = (v: DraftPullVector): string => `vec:${v[0]},${v[1]},${v[2]}`;
export function decodeDraftPullValue(value: unknown): DraftPullValue | undefined {
  if (isDraftPull(value)) return value;
  if (isDraftPullVector(value)) return [value[0], value[1], value[2]];
  if (typeof value === 'string' && value.startsWith('vec:')) {
    const parts = value.slice(4).split(',').map(Number);
    if (isDraftPullVector(parts)) return [parts[0], parts[1], parts[2]];
  }
  return undefined;
}
export function draftPullUnit(pull: DraftPullValue): [number, number, number] {
  if (typeof pull !== 'string') {
    const mag = Math.hypot(pull[0], pull[1], pull[2]);
    return [pull[0] / mag, pull[1] / mag, pull[2] / mag];
  }
  if (pull === 'x') return [1, 0, 0];
  if (pull === '-x') return [-1, 0, 0];
  if (pull === 'y') return [0, 1, 0];
  if (pull === '-y') return [0, -1, 0];
  if (pull === '-z') return [0, 0, -1];
  return [0, 0, 1];
}
export const formatDraftPullVector = (v: DraftPullVector): string =>
  `[${v.map(n => +n.toPrecision(4)).join(', ')}]`;
export const readDraftPull = (value: unknown): DraftPull => isDraftPull(value) ? value : 'z';
export const draftPulls = pulls;

function exactAxis(vector: readonly number[]): number {
  const axis = vector.findIndex(value => Math.abs(value) === 1);
  return vector.length === 3 && axis >= 0 && vector.every((value, i) => i === axis || value === 0) ? axis : -1;
}

function originalCylinderDraftSource(doc: StudioDoc, ref: BodyRef, axis: number) {
  if (ref.side !== 'solid') return;
  const extrusion = doc.nodes[ref.node];
  if (extrusion?.kind !== 'extrude' || extrusion.cutDepth !== undefined || (extrusion.draft !== undefined && extrusion.draft !== 0)) return;
  const sketch = doc.nodes[extrusion.sketch];
  if (sketch?.kind !== 'sketch' || sketch.profile !== 'circle' || sketch.on || sketch.association
    || sketch.pocketFloor || sketch.regions?.length) return;
  const plane = sketch.plane;
  if (plane) {
    const x = exactAxis(plane.xAxis);
    if (exactAxis(plane.normal) !== axis || x < 0 || x === axis || !plane.origin.every(Number.isFinite)) return;
  } else if (axis !== 2) return;
  const owner = featureId(doc.nodes, ref.node);
  if (sketch.holes?.length) {
    const [bore] = sketch.holes, [arc] = bore;
    if (axis !== 2 || sketch.holes.length !== 1 || bore.length !== 1 || arc.kind !== 'arc'
      || typeof extrusion.height !== 'number' || !Number.isFinite(extrusion.height) || extrusion.height <= 0
      || extrusion.from !== undefined && (typeof extrusion.from !== 'number' || !Number.isFinite(extrusion.from))
      || typeof sketch.radius !== 'number' || !Number.isFinite(sketch.radius) || sketch.radius <= 0
      || !arc.center.every((value, i) => typeof value === 'number' && Number.isFinite(value) && value === sketch.center[i])
      || !arc.start.every(value => typeof value === 'number' && Number.isFinite(value))) return;
    return { owner, wall: `${owner}.side`, bore: `${owner}.hole0.side`, faceCount: 6, needsBothWalls: !!plane };
  }
  return { owner, wall: `${owner}.side`, faceCount: 4, needsBothWalls: false };
}

const draftEnd = (pull: DraftPull, bottom: number, top: number) => pull.startsWith('-') ? Math.max(bottom, top) : Math.min(bottom, top);

function draftWallRole(source: NonNullable<ReturnType<typeof originalCylinderDraftSource>>, name: string) {
  if (source.bore && name.startsWith(source.bore)) return 'bore';
  if (name.startsWith(source.wall)) return 'outside';
}

/** Complete picked walls on original circular or coaxial annular stock. */
export function originalCylinderDraftSelection(ctx: Ctx, pull: DraftPull): { faces: string[]; end: number } | undefined {
  const picks = ctx.selection.faces;
  if (!picks.length || picks.length > 2 || picks.some(pick => pick.body !== picks[0].body)) return;
  const direction = pull.slice(-1), axis = 'xyz'.indexOf(direction);
  const body = ctx.bodies[picks[0].body], ref = body?.ref;
  if (!ref || body.topology?.bodyCount !== 1) return;
  const source = originalCylinderDraftSource(ctx.doc, ref, axis);
  if (!source || source.needsBothWalls && picks.length !== 2 || body.mesh.faces.length !== (source.bore ? 4 : 3)) return;
  const roles = new Set<string>(), faces: string[] = [];
  for (const pick of picks) {
    const face = body.mesh.faces[pick.face], role = face && draftWallRole(source, face.name);
    if (!role || roles.has(role) || face.exact?.kind !== 'cylinder'
      || exactAxis(face.exact.a) !== axis || face.nativeFaces?.length !== 2) return;
    const pair = face.nativeFaces.map(member => member.name).sort();
    if (pair[0] !== face.name + '#1' || pair[1] !== face.name + '#2') return;
    roles.add(role);
    faces.push(...pair);
  }
  const [bottom, top] = ['bottom', 'top'].map(cap => body.mesh.faces.find(candidate => candidate.nativePlaneName === source.owner + '.' + cap)?.nativeAxisPlane);
  if (bottom?.axis !== direction || top?.axis !== direction) return;
  return { faces: faces.sort(), end: draftEnd(pull, bottom.at, top.at) };
}

export type DraftSidesMode = 'one' | 'symmetric' | 'two';

const DRAFT_SIDES_OPTIONS = [
  { value: 'one', label: 'One side' },
  { value: 'symmetric', label: 'Symmetric (parting plane)' },
  { value: 'two', label: 'Two sides (parting plane)' },
];
const DRAFT_NEUTRAL_MODE_OPTIONS = [
  { value: 'auto', label: 'Body end' },
  { value: 'fixed', label: 'Fixed coordinate' },
];
const DRAFT_STANDARD_PULL_OPTIONS = pulls.map(pull => ({ value: pull, label: draftLabel(pull) }));
const DRAFT_BASE_PREFIX_FIELDS: readonly Field[] = [
  { key: 'sides', label: 'Sides', kind: 'choice', options: DRAFT_SIDES_OPTIONS },
  { key: 'deg', label: 'Angle', kind: 'deg', min: -45, max: 45, step: 1 },
  { key: 'deg2', label: 'Angle 2 (−pull side)', kind: 'deg', min: -45, max: 45, step: 1, when: values => values.sides === 'two' },
];
const DRAFT_BASE_SUFFIX_FIELDS: readonly Field[] = [
  { key: 'neutralMode', label: 'Neutral plane', kind: 'choice', options: DRAFT_NEUTRAL_MODE_OPTIONS, when: values => (values.sides ?? 'one') === 'one' },
  { key: 'neutral', label: 'Neutral / parting coordinate', kind: 'mm', min: -10000, max: 10000, when: values => values.neutralMode === 'fixed' || values.sides === 'symmetric' || values.sides === 'two' },
];
const DEFAULT_DRAFT_FIELDS: Field[] = [
  ...DRAFT_BASE_PREFIX_FIELDS,
  { key: 'pull', label: 'Pull', kind: 'choice', options: DRAFT_STANDARD_PULL_OPTIONS },
  ...DRAFT_BASE_SUFFIX_FIELDS,
];

export const draftInputs = (customPull?: DraftPullVector): Field[] => (
  customPull
    ? [
        ...DRAFT_BASE_PREFIX_FIELDS,
        { key: 'pull', label: 'Pull', kind: 'choice', options: [
          { value: encodeDraftPullVector(customPull), label: `Axis ${formatDraftPullVector(customPull)}` },
          ...DRAFT_STANDARD_PULL_OPTIONS,
        ] },
        ...DRAFT_BASE_SUFFIX_FIELDS,
      ]
    : DEFAULT_DRAFT_FIELDS
);

export function draftAngle2(values: Values): number | undefined {
  const sides = values.sides ?? 'one';
  if (sides === 'one') return undefined;
  const raw = sides === 'symmetric' ? values.deg : values.deg2;
  const deg2 = Number(raw);
  if (!(Number.isFinite(deg2) && deg2 !== 0 && Math.abs(deg2) < 45)) {
    throw refusal('DRAFT_ANGLE', 'Second draft angle must be nonzero and below 45° in size.');
  }
  return deg2;
}

export function draftNeutral(values: Values): number | undefined {
  const sides = values.sides ?? 'one';
  const value = values.neutral;
  if (sides === 'one' && (values.neutralMode === 'auto' || values.neutralMode === undefined && value === undefined)) return undefined;
  if (sides !== 'one' && (value === undefined || value === '')) return undefined;
  const neutral = Number(value);
  if (value === '' || !Number.isFinite(neutral) || Math.abs(neutral) > 10000)
    throw refusal('VALUE', 'Draft neutral must be a finite coordinate within ±10000 mm.');
  return neutral;
}

export function draftNeutralStep(values: Values, automatic: (pull: DraftPullValue) => number | undefined) {
  const pull = decodeDraftPullValue(values.pull) ?? 'z';
  const axis = typeof pull === 'string' ? pull.slice(-1).toUpperCase() : 'Pull';
  const sides = values.sides ?? 'one';
  let neutral: number | undefined;
  try { neutral = draftNeutral(values); } catch { /* The input is still being edited. */ }
  if (sides !== 'one') {
    return {
      label: 'Parting plane',
      text: neutral === undefined ? `${axis} midplane of body` : `${axis} = ${neutral} mm`,
      done: true,
    };
  }
  const fromBody = values.neutralMode !== 'fixed';
  if (fromBody) neutral = automatic(pull);
  return { label: 'Neutral', text: neutral === undefined ? axis + (fromBody
    ? (typeof pull === 'string' && pull.startsWith('-') ? ' maximum of original body' : ' minimum of original body')
    : ' world coordinate') : `${axis} = ${neutral} mm`, done: neutral !== undefined || fromBody };
}

export function draftNeutralDefault(
  values: Values,
  changed: readonly string[],
  automatic: (pull: DraftPullValue) => number | undefined,
  midpoint?: (pull: DraftPullValue) => number | undefined,
): Values {
  const pull = decodeDraftPullValue(values.pull) ?? 'z';
  const sides = values.sides ?? 'one';
  if (sides !== 'one' && (changed.includes('sides') || changed.includes('pull'))) {
    const mid = midpoint?.(pull);
    return {
      ...values,
      ...(values.deg2 === undefined ? { deg2: values.deg ?? 5 } : {}),
      ...(mid !== undefined ? { neutral: mid } : {}),
    };
  }
  if (values.neutralMode !== 'fixed' || !changed.includes('neutralMode')) return values;
  return { ...values, neutral: automatic(pull) ?? '' };
}

interface SavedDraftWall { parent: BodyRef; faces: readonly string[] }

function cylinderDraftBodyEnd(doc: StudioDoc, target: Brep, wall: SavedDraftWall, pull: DraftPull, axis: number): number | undefined {
  const source = originalCylinderDraftSource(doc, wall.parent, axis);
  if (!source || target.bodies.length !== 1 || target.bodies[0].kind !== 'solid' || target.faces.length !== source.faceCount
    || source.needsBothWalls && wall.faces.length !== 4
    || (wall.faces.length !== 2 && !(source.bore && wall.faces.length === 4))) return;
  const first = wall.faces.filter(name => name.endsWith('#1'));
  const roles = first.map(name => draftWallRole(source, name));
  if (first.length * 2 !== wall.faces.length || roles.some(role => !role) || new Set(roles).size !== roles.length
    || first.some(name => !wall.faces.includes(name.slice(0, -1) + '2'))) return;
  const sameWall = target.faces.filter(face => face.name !== undefined && wall.faces.includes(face.name));
  if (sameWall.length !== wall.faces.length || sameWall.some(face => {
    const geometry = faceGeometry(face);
    const bore = !!face.name && draftWallRole(source, face.name) === 'bore';
    return geometry.kind !== 'cylinder' || exactAxis(geometry.a) !== axis || source.bore !== undefined && geometry.out !== (bore ? -1 : 1);
  })) return;
  const stations = ['bottom', 'top'].map(end => {
    const surface = target.faces.find(face => face.name === source.owner + '.' + end)?.surface;
    if (!surface || surface.kind !== 'surface') return undefined;
    const poles = surface.controlPoints.flat(), at = poles[0]?.[axis];
    return typeof at === 'number' && Number.isFinite(at) && poles.every(p => p[axis] === at) ? at : undefined;
  });
  const [bottom, top] = stations;
  return bottom !== undefined && top !== undefined && bottom !== top ? draftEnd(pull, bottom, top) : undefined;
}

/** Exact end of straight stock, or the authored cap of a saved complete cylindrical wall. */
export function draftBodyEnd(doc: StudioDoc, key: string, pull: DraftPullValue, wall?: SavedDraftWall): number | undefined {
  try {
    const target = partBreps(doc).find(output => output.key === key)?.brep;
    if (!target || target.faces.some(face => face.surface.kind === 'facets')) return undefined;
    if (typeof pull !== 'string') {
      const u = draftPullUnit(pull);
      let coordinate = Infinity;
      const include = (point: readonly number[]) => {
        const s = point[0] * u[0] + point[1] * u[1] + point[2] * u[2];
        if (s < coordinate) coordinate = s;
      };
      for (const vertex of target.vertices) include(vertex.point);
      for (const edge of target.edges) for (const point of edge.curve.controlPoints) include(point);
      return Number.isFinite(coordinate) ? coordinate : undefined;
    }
    const axis = 'xyz'.indexOf(pull.slice(-1)), max = pull.startsWith('-');
    if (target.edges.some(edge => edge.curve.degree !== 1 || edge.curve.controlPoints.length !== 2)) {
      if (wall && ([0, 1, 2] as const).some(a => originalCylinderDraftSource(doc, wall.parent, a) !== undefined)) {
        return cylinderDraftBodyEnd(doc, target, wall, pull, axis);
      }
      if (wall && !wall.faces.every(name => target.faces.some(f => f.name === name || (f.name ?? '').split('#')[0] === name))) {
        return undefined;
      }
    }
    let coordinate = max ? -Infinity : Infinity;
    const include = (point: readonly number[]) => {
      coordinate = max ? Math.max(coordinate, point[axis]) : Math.min(coordinate, point[axis]);
    };
    for (const vertex of target.vertices) include(vertex.point);
    for (const edge of target.edges) for (const point of edge.curve.controlPoints) include(point);
    return Number.isFinite(coordinate) ? coordinate : undefined;
  } catch { return undefined; }
}

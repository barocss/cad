// R7 (cad's facade): the kernel's backend for the one part implementation — a spec written as CadPartDocument features,
// and the kernel's results through ./core. Feature ids go by kind and number (sketch1, extrude1, hole1 …). A body is an
// output, by its id.
import type { CadPartDocument, CadPartFeature, CadPartOutput } from '../part/part-model.js';
import { supportsQuarterRimFillet } from '../blend/edge-finish.js';
import { massOf, meshOf, outputsOf, selectionOf, stepOf, stlOf } from './core.js';
import { Part, type PartBackend } from './part.js';
import type { FeatureSpec } from './spec.js';
import { refuse } from './refusal.js';
import type { RawNurbsPath } from '../features/curve-cut-pattern.js';

const emptyDocument = (): CadPartDocument => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [] });

function nextId(doc: CadPartDocument, kind: string): string {
  const taken = new Set(doc.features.map(f => f.id));
  let n = 1;
  while (taken.has(`${kind}${n}`)) n++;
  return `${kind}${n}`;
}

const outputs = (doc: CadPartDocument): readonly CadPartOutput[] => doc.features.length ? outputsOf(doc) : [];

function output(doc: CadPartDocument, body: string): CadPartOutput {
  const all = outputs(doc), found = all.find(o => o.id === body);
  if (!found) throw refuse('BODY_UNKNOWN', `no body ${body} in the part; its bodies are ${all.map(o => o.id).join(', ') || 'none'}`);
  return found;
}

const AXES = ['x', 'y', 'z'] as const;
// (The studio's circular-pattern step, to a millionth of a degree: an even share of a full turn, or the span over the gaps.)
const step = (span: number, count: number) => Math.round((span >= 360 ? 360 / count : span / (count - 1)) * 1e6) / 1e6;

// (The features a spec writes, `body` the output it acts on — given by the part for every verb that acts on one.)
function featuresOf(doc: CadPartDocument, spec: FeatureSpec, body: string | null): CadPartFeature[] {
  const target = () => output(doc, body!).id;
  switch (spec.command) {
    case 'box': {
      const { w, d, h, x, y, z } = spec.values, sketch = nextId(doc, 'sketch'), extrude = nextId(doc, 'extrude');
      return [{ id: sketch, kind: 'sketch', profile: 'rectangle', min: [x, y], max: [x + w, y + d] }, { id: extrude, kind: 'extrude', sketch, height: h, ...(z ? { from: z } : {}) }];
    }
    case 'cylinder': {
      const { r, h, x, y, z } = spec.values, sketch = nextId(doc, 'sketch'), extrude = nextId(doc, 'extrude');
      return [{ id: sketch, kind: 'sketch', profile: 'circle', center: [x, y], radius: r }, { id: extrude, kind: 'extrude', sketch, height: h, ...(z ? { from: z } : {}) }];
    }
    case 'extrude': {
      const sketch = nextId(doc, 'sketch'), { h, draft } = spec.values;
      return [{ id: sketch, kind: 'sketch', ...spec.sketch } as CadPartFeature, { id: nextId(doc, 'extrude'), kind: 'extrude', sketch, height: h, ...(draft ? { draft } : {}) }];
    }
    case 'thin-extrude': {
      const sketch = nextId(doc, 'sketch'), v = spec.values;
      return [
        { id: sketch, kind: 'sketch', ...spec.sketch } as CadPartFeature,
        {
          id: nextId(doc, 'thin_extrude'),
          kind: 'thin-extrude',
          sketch,
          wallThickness: v.wallThickness,
          wallSide: v.wallSide,
          endCap: v.endCap,
          extent: v.extent,
          height: v.h,
          ...(v.height2 !== undefined ? { height2: v.height2 } : {}),
          ...(v.from !== undefined ? { from: v.from } : {}),
          ...(v.draft !== undefined ? { draft: v.draft } : {}),
          ...(v.draft2 !== undefined ? { draft2: v.draft2 } : {}),
          ...(v.toObject !== undefined ? { toObject: v.toObject } : {}),
          ...(v.op !== undefined ? { op: v.op } : {}),
          ...(v.target !== undefined ? { target: v.target } : {}),
        },
      ];
    }
    case 'sew':
      return [{ id: nextId(doc, 'sew'), kind: 'sew', surfaces: spec.surfaces, ...(spec.values.tol ? { tolerance: spec.values.tol } : {}) }];
    case 'thicken':
      return [{ id: nextId(doc, 'thicken'), kind: 'thicken', surface: spec.surface, thickness: spec.values.t, ...(spec.values.side ? { side: spec.values.side } : {}), ...(spec.values.mode ? { mode: spec.values.mode } : {}) }];
    case 'revolve': {
      const sketch = nextId(doc, 'sketch'), { axis, deg } = spec.values;
      return [{ id: sketch, kind: 'sketch', ...spec.sketch } as CadPartFeature, { id: nextId(doc, 'revolve'), kind: 'revolve', sketch, axis: { origin: [0, 0], direction: axis }, angle: deg }];
    }
    case 'hole': {
      // (As the studio's hole command writes it: the axis and side from the face's normal — Z and the far side left
      // out — and the face it goes into by name, D148; oblique planar faces omit axis/side so the kernel derives them.)
      const on = output(doc, body!), face = selectionOf(on).faces().list().find(f => f.name === spec.face);
      if (!face || face.kind !== 'plane') throw refuse('FACE_NOT_FLAT', `no flat face ${spec.face} on the body`);
      const k = [0, 1, 2].find(i => Math.abs(Math.abs(face.normal[i]) - 1) < 1e-6);
      const { d, x, y, depth } = spec.values;
      if (k === undefined) {
        return [{ id: nextId(doc, 'hole'), kind: 'hole', target: on.id, center: [x, y], radius: d / 2, face: face.name, ...(depth !== undefined ? { depth } : {}) }];
      }
      const axis = AXES[k], side = face.normal[k] > 0 ? 'max' : 'min';
      return [{ id: nextId(doc, 'hole'), kind: 'hole', target: on.id, center: [x, y], radius: d / 2, ...(axis === 'z' ? {} : { axis }), ...(side === 'min' ? { side } : {}), face: face.name, ...(depth !== undefined ? { depth } : {}) }];
    }
    case 'fillet': {
      const cliff = { ...(spec.values.keepTopEdge ? { keepTopEdge: true } : {}), ...(spec.values.rollOver ? { rollOver: true } : {}), ...(spec.values.overflow === 'auto' ? { overflow: 'auto' as const } : {}), ...(spec.values.cornerSolution ? { cornerSolution: spec.values.cornerSolution } : {}) };
      if (spec.values.endRadius === undefined) return [{ id: nextId(doc, 'fillet'), kind: 'fillet', target: target(), edges: [...spec.edges], radius: spec.values.radius, ...cliff }];
      const on = output(doc, body!), edge = selectionOf(on).edges().list().find(e => e.names.includes(spec.edges[0]));
      if (!edge) throw refuse('SELECTION_UNKNOWN', 'the variable fillet edge is no longer on the selected body');
      return [{ id: nextId(doc, 'fillet'), kind: 'fillet', target: on.id, edges: [...spec.edges], radii: [
        { at: [...edge.a], radius: spec.values.radius, atEnd: true }, { at: [...edge.b], radius: spec.values.endRadius, atEnd: true },
      ], ...cliff }];
    }
    case 'chamfer':
      return [{
        id: nextId(doc, 'chamfer'), kind: 'chamfer', target: target(), edges: [...spec.edges], distance: spec.values.distance,
        ...(spec.values.distance2 !== undefined ? { distance2: spec.values.distance2 } : {}),
        ...(spec.values.angle !== undefined ? { angle: spec.values.angle } : {}),
        ...(spec.values.flip ? { flip: true } : {}),
        ...(spec.values.overflow === 'auto' ? { overflow: 'auto' as const } : {}),
      }];
    case 'cylindrical-wrap': {
      const { u0, u1, v0, v1, height } = spec.values;
      return [{ id: nextId(doc, 'cylindrical-wrap'), kind: 'cylindrical-wrap', target: target(), faces: [spec.face], rectangle: { u: [u0, u1], v: [v0, v1] }, height }];
    }
    case 'shell':
      return [{ id: nextId(doc, 'shell'), kind: 'shell', target: target(), thickness: spec.values.t, ...(spec.faces.length ? { open: [...spec.faces] } : {}) }];
    case 'draft': {
      const pull = spec.values.pullX !== undefined && spec.values.pullY !== undefined && spec.values.pullZ !== undefined
        ? [spec.values.pullX, spec.values.pullY, spec.values.pullZ] as [number, number, number]
        : spec.values.pull;
      return [{
        id: nextId(doc, 'draft'),
        kind: 'draft',
        target: target(),
        faces: [...spec.faces],
        angle: spec.values.angle,
        ...(spec.values.angle2 !== undefined ? { angle2: spec.values.angle2 } : {}),
        ...(pull !== undefined ? { pull } : {}),
        ...(spec.values.neutral !== undefined ? { neutral: spec.values.neutral } : {}),
        ...(spec.values.hingeEdge !== undefined ? { hingeEdge: spec.values.hingeEdge } : {}),
      }];
    }
    case 'offset-face':
      return [{ id: nextId(doc, 'offset-face'), kind: 'offset-face', target: target(), face: spec.face, distance: spec.values.distance }];
    case 'union': case 'difference': case 'intersect': {
      const toolFeature = doc.features.find(f => f.id === spec.tool);
      const toolId = toolFeature && (toolFeature.kind === 'intersect' || toolFeature.kind === 'union' || toolFeature.kind === 'difference')
        ? toolFeature.id
        : output(doc, spec.tool).id;
      return [{ id: nextId(doc, spec.command), kind: spec.command, target: target(), tool: toolId }];
    }
    case 'linear-pattern': {
      const { axis, spacing, count, dx, dy, dz } = spec.values;
      if (axis === 'n') {
        return [{ id: nextId(doc, 'linear-pattern'), kind: 'linear-pattern', target: target(), direction: [dx ?? 1, dy ?? 0, dz ?? 0], spacing, count }];
      }
      return [{ id: nextId(doc, 'linear-pattern'), kind: 'linear-pattern', target: target(), axis, spacing, count }];
    }
    case 'linear-feature-pattern': {
      const { axis, spacing, count } = spec.values;
      return [{ id: nextId(doc, 'linear-feature-pattern'), kind: 'linear-feature-pattern', target: target(), axis, spacing, count }];
    }
    case 'rectangular-feature-pattern': {
      const { axis, spacing, count, axis2, spacing2, count2 } = spec.values;
      return [{ id: nextId(doc, 'rectangular-feature-pattern'), kind: 'rectangular-feature-pattern', target: target(), axis, spacing, count, axis2, spacing2, count2 }];
    }
    case 'fill-feature-pattern': {
      const { spacing, count, spacing2, count2, margin } = spec.values;
      return [{ id: nextId(doc, 'fill-feature-pattern'), kind: 'fill-feature-pattern', target: target(), region: spec.region, anchor: spec.anchor, spacing, count, spacing2, count2, ...(margin !== undefined ? { margin } : {}) }];
    }
    case 'curve-feature-pattern': {
      const { spacing, count } = spec.values;
      // The evaluator gives a typed CAPABILITY refusal for a direct reference: the kernel has no direct sources.
      return [{ id: nextId(doc, 'curve-feature-pattern'), kind: 'curve-feature-pattern', target: target(), path: spec.path as RawNurbsPath, spacing, count }];
    }
    case 'circular-pattern': {
      const { axis, count, span, px, py, pz = 0, ax, ay, az } = spec.values;
      const pivot: [number, number, number] = axis === 'x' ? [0, py, pz] : axis === 'y' ? [px, 0, pz] : [px, py, pz];
      const hasPivot = pivot[0] !== 0 || pivot[1] !== 0 || pivot[2] !== 0;
      if (axis === 'n') {
        return [{ id: nextId(doc, 'circular-pattern'), kind: 'circular-pattern', target: target(), axisVector: [ax ?? 0, ay ?? 0, az ?? 1], angle: step(span, count), count, ...(hasPivot ? { pivot } : {}) }];
      }
      return [{ id: nextId(doc, 'circular-pattern'), kind: 'circular-pattern', target: target(), axis, angle: step(span, count), count, ...(hasPivot ? { pivot } : {}) }];
    }
    case 'mirror': {
      // (As the studio writes it: the kernel mirrors across planes through the origin, so a plane elsewhere is a move
      // there, the mirror and the move back.)
      const { plane, at } = spec.values;
      if (!at) return [{ id: nextId(doc, 'mirror'), kind: 'mirror', target: target(), plane, keep: true }];
      const k = { yz: 0, xz: 1, xy: 2 }[plane], shift = (v: number): [number, number, number] => { const o: [number, number, number] = [0, 0, 0]; o[k] = v; return o; };
      const there = nextId(doc, 'translate'), mirrored = nextId(doc, 'mirror'), back = `translate${Number(there.slice(9)) + 1}`;
      return [{ id: there, kind: 'translate', target: target(), offset: shift(-at) }, { id: mirrored, kind: 'mirror', target: there, plane, keep: true }, { id: back, kind: 'translate', target: mirrored, offset: shift(at) }];
    }
    case 'scale': {
      const { factor, px, py, pz } = spec.values;
      return [{ id: nextId(doc, 'scale'), kind: 'scale', target: target(), factor, ...(px || py || pz ? { pivot: [px, py, pz] } : {}) }];
    }
    case 'split': {
      const v = spec.values;
      return [{ id: nextId(doc, 'split'), kind: 'split', target: target(), ...(v.axis === 'n' ? { normal: [v.nx, v.ny, v.nz] } : { axis: v.axis }), at: v.at }];
    }
    case 'gear': case 'gear-mesh': case 'spring': case 'fastener':
      throw refuse('UNAVAILABLE', `${spec.command} is a studio command: use @barocss/cad-model/api's part (the kernel's own gear and thread features take a set of their own)`);
    case 'move':
      return [{ id: nextId(doc, 'translate'), kind: 'translate', target: target(), offset: [spec.values.x, spec.values.y, spec.values.z] }];
    case 'rotate': {
      const { axis, angle, px, py, pz } = spec.values;
      return [{ id: nextId(doc, 'rotate'), kind: 'rotate', target: target(), axis, angle: angle, ...(px || py || pz ? { pivot: [px, py, pz] } : {}) }];
    }
  }
}

/**
 * R7.4d: which of a verb's options take a parameter in a CadPartDocument, and where — the feature, counted from the
 * first one the spec writes, and the path to the leaf holding the value as it is. The studio's set (its ƒ editor's),
 * less what the kernel's document holds as a plain number: a revolve's angle, a pattern's count, a scale's factor.
 */
const BINDS: Record<string, Record<string, readonly [feature: number, path: readonly (string | number)[]]>> = {
  box: { w: [0, ['max', 0]], d: [0, ['max', 1]], h: [1, ['height']] },
  cylinder: { x: [0, ['center', 0]], y: [0, ['center', 1]], h: [1, ['height']] },
  extrude: { h: [1, ['height']] },
  'thin-extrude': { h: [1, ['height']], wallThickness: [1, ['wallThickness']], height2: [1, ['height2']] },
  hole: { x: [0, ['center', 0]], y: [0, ['center', 1]] },
  fillet: { radius: [0, ['radius']] },
  chamfer: { distance: [0, ['distance']], distance2: [0, ['distance2']] },
  shell: { t: [0, ['thickness']] },
  draft: { neutral: [0, ['neutral']] },
  thicken: { t: [0, ['thickness']] },
  'cylindrical-wrap': { height: [0, ['height']] },
  'linear-pattern': { spacing: [0, ['spacing']] },
  'linear-feature-pattern': { spacing: [0, ['spacing']] },
  'rectangular-feature-pattern': { spacing: [0, ['spacing']], spacing2: [0, ['spacing2']] },
  'fill-feature-pattern': { spacing: [0, ['spacing']], spacing2: [0, ['spacing2']], margin: [0, ['margin']] },
  'curve-feature-pattern': { spacing: [0, ['spacing']] },
  split: { at: [0, ['at']] },
};

// (A leaf of a feature, read and replaced along a path: the feature copied only on the way to it.)
const leaf = (o: unknown, path: readonly (string | number)[]): unknown => path.reduce<unknown>((v, k) => (v as Record<string | number, unknown>)?.[k], o);
function withLeaf<T>(o: T, path: readonly (string | number)[], value: unknown): T {
  if (!path.length) return value as T;
  const [k, ...rest] = path, copy = (Array.isArray(o) ? [...o] : { ...o }) as Record<string | number, unknown>;
  copy[k] = withLeaf(copy[k], rest, value);
  return copy as T;
}

// (Each option given as a parameter written as the reference in the one leaf that holds its number as it is — a box's
// far corner is x + w, so its w binds only while x is 0 — or refused, naming the options that bind.)
function bound(features: CadPartFeature[], spec: FeatureSpec): CadPartFeature[] {
  const out = [...features], table: Record<string, readonly [feature: number, path: readonly (string | number)[]]> = spec.command === 'fillet' && spec.values.endRadius !== undefined
    ? { endRadius: [0, ['radii', 1, 'radius']] as const }
    : BINDS[spec.command] ?? {}, values = spec.values as unknown as Record<string, unknown>;
  for (const { option, parameter } of spec.bound!) {
    const at = table[option];
    if (!at) throw refuse('PARAMETER_UNBINDABLE', `${spec.command}'s ${option} can't take a parameter in a CadPartDocument (its options that do are ${Object.keys(table).join(', ') || 'none'})`);
    const [k, path] = at;
    if (leaf(out[k], path) !== values[option]) throw refuse('PARAMETER_UNBINDABLE', `${spec.command}'s ${option} doesn't land as it is in one place here, so it can't take ${parameter} (a box's w or d only while its x or y is 0)`);
    out[k] = withLeaf(out[k], path, { parameter });
  }
  return out;
}

export const kernelBackend: PartBackend<CadPartDocument> = {
  empty: emptyDocument,
  copy: doc => structuredClone(doc),
  bodies: doc => outputs(doc).map(o => o.id),
  apply(doc, spec, body) {
    let added = featuresOf(doc, spec, body);
    if (spec.bound?.length) added = bound(added, spec);
    let next = doc;
    for (const feature of added) next = { ...next, features: [...next.features, feature] };
    // (Written, then evaluated once: a feature the kernel refuses is refused here, the part unchanged.)
    outputsOf(next);
    return next;
  },
  select: (doc, body) => selectionOf(output(doc, body)),
  supportsCircularFillet: (doc, body, edge) => supportsQuarterRimFillet(output(doc, body).brep, edge.names[0], [...edge.a], [...edge.b]),
  mass: (doc, body, density) => massOf(output(doc, body), density),
  step: (doc, name) => stepOf(outputs(doc), name),
  meshes: doc => outputs(doc).map(meshOf),
  parameters: doc => doc.parameters,
  withParameters(doc, parameters) {
    const next = { ...doc, parameters };
    if (next.features.length) outputsOf(next);
    return next;
  },
  features: doc => doc.features.map(f => ({ id: f.id, kind: f.kind, label: f.id })),
  suppress(doc, id, suppressed) {
    const i = doc.features.findIndex(f => f.id === id), feat = doc.features[i];
    if (feat.kind === 'sketch' || feat.kind === 'split') throw refuse('UNAVAILABLE', `a ${feat.kind} can't be suppressed`);
    if (!!feat.suppressed === suppressed) return doc;
    const { suppressed: _s, ...rest } = feat; void _s;
    const next = { ...doc, features: doc.features.map((x, k) => k !== i ? x : suppressed ? { ...x, suppressed: true as const } : rest as CadPartFeature) };
    if (next.features.length) outputsOf(next);
    return next;
  },
};

/** A kernel part: the one part over a CadPartDocument, with the kernel's STL besides. */
export class KernelPart extends Part<CadPartDocument> {
  /** The body as binary STL (its display tessellation). */
  stl(): Uint8Array { return stlOf(output(this.document, this.target())); }
}

/**
 * A new kernel part, empty — or continuing from a document of your own (a saved one, or another part's `.doc`): it is
 * evaluated once, and the part's verbs add to it.
 */
export function part(name = 'part', doc?: CadPartDocument): KernelPart {
  if (doc === undefined) return new KernelPart(kernelBackend, name, emptyDocument());
  if (doc?.format !== 'barocss-cad-part') throw refuse('VALUE', 'a kernel part continues from a CadPartDocument (format barocss-cad-part)');
  const own = structuredClone(doc);
  if (own.features.length) outputsOf(own);
  return new KernelPart(kernelBackend, name, own);
}

// Studio commands for `tangent-plane`, `plane-at-angle`, `three-point-plane`, and `midplane`.
import type { Command, Ctx, Field, Values } from './commands';
import { withNode } from '../doc/graph';
import { featureLabel } from '../doc/labels';
import type {
  BodyRef,
  DocPlane,
  ModelNode,
  PlanarFaceOrPlaneSource,
  PlaneAxisSource,
  PlanePointSource,
  SketchNode,
  StudioDoc,
} from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { constructionPlaneIndices } from '../engine/constructionPlanes';
import { refusal } from '../engine/refusal';

const ok = { ok: true as const };
const no = (reason: string) => ({ ok: false as const, reason });
const bodyLabel = (doc: StudioDoc, body: BodyResult): string =>
  body.ref ? featureLabel(doc.nodes[body.ref.node], body.ref.node, doc.nodes) : body.key;
const bodyRefOf = (body: BodyResult): BodyRef => body.ref!;

const DATUM_PLANES: Record<'xy' | 'xz' | 'yz', DocPlane> = {
  xy: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  xz: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
  yz: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
};

interface FaceCandidate {
  value: string;
  label: string;
  bodyIndex: number;
  faceNames: string[];
  normal: readonly [number, number, number];
}

interface AxisCandidate {
  value: string;
  label: string;
  source: PlaneAxisSource;
}

interface PointCandidate {
  value: string;
  label: string;
  source: PlanePointSource;
}

function collectFaceCandidates(ctx: Ctx, kindFilter: 'curved' | 'plane'): FaceCandidate[] {
  const out: FaceCandidate[] = [];
  for (let b = 0; b < ctx.bodies.length; b++) {
    const body = ctx.bodies[b];
    if (!body?.ref) continue;
    const bLabel = bodyLabel(ctx.doc, body);
    const seen = new Set<string>();
    for (const face of body.mesh.faces) {
      if (face.kind !== kindFilter || face.facet) continue;
      const names = face.nativeFaces?.length
        ? [...new Set(face.nativeFaces.map(n => n.name).filter(Boolean))]
        : [face.nativePlaneName ?? face.name].filter((s): s is string => typeof s === 'string' && s.length > 0 && !s.includes('+'));
      if (!names.length) continue;
      const key = `${b}:${names[0]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        value: key,
        label: `${bLabel} · ${names[0]}`,
        bodyIndex: b,
        faceNames: names,
        normal: face.normal,
      });
    }
  }
  return out;
}

function collectAxisCandidates(ctx: Ctx): AxisCandidate[] {
  const out: AxisCandidate[] = [];
  const addEdge = (bodyIdx: number, edgeIdx: number) => {
    const body = ctx.bodies[bodyIdx];
    const edge = body?.mesh.edges[edgeIdx];
    const name = edge?.names.find(n => n && !n.includes('+'));
    if (!body?.ref || !edge?.straight || !name) return;
    const value = `edge:${bodyIdx}:${name}`;
    if (out.some(c => c.value === value)) return;
    out.push({
      value,
      label: `${bodyLabel(ctx.doc, body)} · ${name}`,
      source: { kind: 'edge', parent: bodyRefOf(body), edge: name },
    });
  };

  if (ctx.selection.edges.length === 1) {
    addEdge(ctx.selection.edges[0].body, ctx.selection.edges[0].edge);
  }
  for (let b = 0; b < ctx.bodies.length; b++) {
    const body = ctx.bodies[b];
    if (!body?.ref) continue;
    for (let e = 0; e < body.mesh.edges.length; e++) {
      addEdge(b, e);
    }
  }

  for (let i = 0; i < ctx.doc.nodes.length; i++) {
    const node = ctx.doc.nodes[i];
    if (!node || node.suppressed) continue;
    if (node.kind === 'sketch') {
      const sk = node as SketchNode;
      const segCount = sk.profile === 'rectangle' ? 4 : sk.profile === 'polygon' ? sk.points.length : sk.profile === 'loop' ? sk.segments.length : 0;
      for (let s = 0; s < segCount; s++) {
        if (sk.profile === 'loop' && sk.segments[s]?.kind !== 'line') continue;
        out.push({
          value: `sketch:${i}:${s}`,
          label: `Sketch ${i + 1} · edge ${s + 1}`,
          source: { kind: 'sketch', sketch: i, segment: s },
        });
      }
    } else if (node.kind === 'skeleton') {
      const skel = node as Extract<ModelNode, { kind: 'skeleton' }>;
      for (let s = 0; s < skel.segments.length; s++) {
        out.push({
          value: `skeleton:${i}:${s}`,
          label: `3D Sketch ${i + 1} · seg ${s + 1}`,
          source: { kind: 'skeleton', skeleton: i, segment: s },
        });
      }
    }
  }

  out.push(
    { value: 'datum:x', label: 'X axis', source: { kind: 'datum', axis: 'x' } },
    { value: 'datum:y', label: 'Y axis', source: { kind: 'datum', axis: 'y' } },
    { value: 'datum:z', label: 'Z axis', source: { kind: 'datum', axis: 'z' } },
  );
  return out;
}

function collectPlanarOptions(ctx: Ctx, includeAuto = false): { options: { value: string; label: string }[]; resolve: (v: string) => PlanarFaceOrPlaneSource | undefined } {
  const planes = collectFaceCandidates(ctx, 'plane');
  const planeRefs = constructionPlaneIndices(ctx.doc.nodes);
  const options: { value: string; label: string }[] = [
    ...(includeAuto ? [{ value: 'auto', label: 'Default reference' }] : []),
    ...planes.map(p => ({ value: `face:${p.value}`, label: p.label })),
    ...planeRefs.map(idx => ({
      value: `plane:${idx}`,
      label: featureLabel(ctx.doc.nodes[idx], idx, ctx.doc.nodes),
    })),
    { value: 'datum:xy', label: 'XY (top datum)' },
    { value: 'datum:xz', label: 'XZ (front datum)' },
    { value: 'datum:yz', label: 'YZ (right datum)' },
  ];

  const resolve = (value: string): PlanarFaceOrPlaneSource | undefined => {
    if (!value || value === 'auto') return undefined;
    if (value === 'datum:xy') return { kind: 'plane', plane: DATUM_PLANES.xy };
    if (value === 'datum:xz') return { kind: 'plane', plane: DATUM_PLANES.xz };
    if (value === 'datum:yz') return { kind: 'plane', plane: DATUM_PLANES.yz };
    if (value.startsWith('plane:')) {
      const idx = Number(value.slice(6));
      if (Number.isInteger(idx)) return { kind: 'plane-ref', planeRef: idx };
    }
    if (value.startsWith('face:')) {
      const rawKey = value.slice(5);
      const hit = planes.find(p => p.value === rawKey);
      const body = hit ? ctx.bodies[hit.bodyIndex] : undefined;
      if (hit && body?.ref) {
        return { kind: 'face', parent: bodyRefOf(body), faces: hit.faceNames };
      }
    }
    return undefined;
  };
  return { options, resolve };
}

function collectPointCandidates(ctx: Ctx): PointCandidate[] {
  const out: PointCandidate[] = [];
  for (let b = 0; b < ctx.bodies.length; b++) {
    const body = ctx.bodies[b];
    if (!body?.ref) continue;
    const bLabel = bodyLabel(ctx.doc, body);
    const seen = new Set<string>();
    for (const edge of body.mesh.edges) {
      const edgeName = edge.names.find(n => n && !n.includes('+'));
      if (!edgeName) continue;
      for (const end of ['start', 'end'] as const) {
        const key = `edge-end:${b}:${edgeName}:${end}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          value: key,
          label: `${bLabel} · ${edgeName} (${end})`,
          source: { kind: 'edge-end', parent: bodyRefOf(body), edge: edgeName, end },
        });
      }
    }
  }
  for (let i = 0; i < ctx.doc.nodes.length; i++) {
    const node = ctx.doc.nodes[i];
    if (!node || node.suppressed) continue;
    if (node.kind === 'sketch') {
      const sk = node as SketchNode;
      const ptCount = sk.profile === 'rectangle' ? 4 : sk.profile === 'polygon' ? sk.points.length : sk.profile === 'loop' ? sk.segments.length : 1;
      for (let p = 0; p < ptCount; p++) {
        out.push({
          value: `sketch-pt:${i}:${p}`,
          label: `Sketch ${i + 1} · pt ${p + 1}`,
          source: { kind: 'sketch-point', sketch: i, point: p },
        });
      }
    } else if (node.kind === 'skeleton') {
      const skel = node as Extract<ModelNode, { kind: 'skeleton' }>;
      for (let p = 0; p < skel.points.length; p++) {
        out.push({
          value: `skeleton-pt:${i}:${p}`,
          label: `3D Sketch ${i + 1} · pt ${p + 1}`,
          source: { kind: 'skeleton-point', skeleton: i, point: p },
        });
      }
    }
  }
  return out;
}

function parsePoint3Text(text: unknown, role: string): [number, number, number] {
  if (typeof text !== 'string') throw refusal('BAD_VALUE', `${role}: enter x, y, z coordinates separated by commas.`);
  const parts = text.split(',').map(s => Number(s.trim()));
  if (parts.length !== 3 || parts.some(v => !Number.isFinite(v))) {
    throw refusal('BAD_VALUE', `${role}: expected three finite coordinates like "10, 20, 0".`);
  }
  return [parts[0], parts[1], parts[2]];
}

function pickedFaceValue(ctx: Ctx, pickIdx: number, prefix: 'curved' | 'face'): string | null {
  const pick = ctx.selection.faces[pickIdx];
  if (!pick) return null;
  const body = ctx.bodies[pick.body];
  const face = body?.mesh.faces[pick.face];
  if (!body?.ref || !face || face.facet) return null;
  const name = face.nativeFaces?.[0]?.name ?? face.nativePlaneName ?? face.name;
  if (!name || name.includes('+')) return null;
  if (prefix === 'curved' && face.kind === 'curved') return `${pick.body}:${name}`;
  if (prefix === 'face' && face.kind === 'plane') return `face:${pick.body}:${name}`;
  return null;
}

export const tangentPlaneCommand: Command = {
  id: 'tangent-plane',
  label: 'Tangent plane',
  icon: 'cad-sketch',
  group: 'create',
  keywords: 'construction plane tangent cylinder cone sphere angle point parallel workplane datum',
  hint: 'Create a tangent construction plane on a cylindrical, conical, or spherical face',
  available: ctx => collectFaceCandidates(ctx, 'curved').length
    ? ok
    : no('Create a cylinder, cone, or sphere first.'),
  fields: (ctx): Field[] => {
    const curved = collectFaceCandidates(ctx, 'curved');
    const planar = collectPlanarOptions(ctx, false);
    const pointCandidates = collectPointCandidates(ctx);
    return [
      {
        key: 'face',
        label: 'Curved face',
        kind: 'choice',
        options: curved.map(c => ({ value: c.value, label: c.label })),
        empty: 'No cylindrical, conical, or spherical faces in the model',
      },
      {
        key: 'mode',
        label: 'Define by',
        kind: 'choice',
        options: [
          { value: 'angle', label: 'Angle (deg)' },
          { value: 'point', label: 'Reference point' },
          { value: 'parallel', label: 'Parallel to plane' },
        ],
      },
      {
        key: 'angleDeg',
        label: 'Angle',
        kind: 'deg',
        min: -360,
        max: 360,
        step: 15,
        when: v => v.mode === 'angle',
      },
      {
        key: 'elevationDeg',
        label: 'Elevation',
        kind: 'deg',
        min: -90,
        max: 90,
        step: 15,
        when: v => v.mode === 'angle',
      },
      {
        key: 'pointSource',
        label: 'Point pick',
        kind: 'choice',
        options: [
          { value: 'custom', label: 'Custom X, Y, Z' },
          ...pointCandidates.map(c => ({ value: c.value, label: c.label })),
        ],
        when: v => v.mode === 'point',
      },
      {
        key: 'pointText',
        label: 'X, Y, Z (mm)',
        kind: 'text',
        maxLength: 64,
        when: v => v.mode === 'point' && v.pointSource === 'custom',
      },
      {
        key: 'parallel',
        label: 'Parallel plane',
        kind: 'choice',
        options: planar.options,
        when: v => v.mode === 'parallel',
      },
      {
        key: 'flip',
        label: 'Orientation',
        kind: 'choice',
        options: [{ value: 'forward', label: 'Default' }, { value: 'flipped', label: 'Opposite / Flipped' }],
      },
    ];
  },
  defaults: (ctx): Values => {
    const curved = collectFaceCandidates(ctx, 'curved');
    const pickedCurved = pickedFaceValue(ctx, 0, 'curved') ?? pickedFaceValue(ctx, 1, 'curved');
    const pickedPlanar = pickedFaceValue(ctx, 0, 'face') ?? pickedFaceValue(ctx, 1, 'face');
    return {
      face: pickedCurved ?? curved[0]?.value ?? '',
      mode: pickedPlanar ? 'parallel' : 'angle',
      angleDeg: 0,
      elevationDeg: 0,
      pointSource: 'custom',
      pointText: '30, 0, 10',
      parallel: pickedPlanar ?? 'datum:xz',
      flip: 'forward',
    };
  },
  build: (ctx, values): StudioDoc => {
    const curved = collectFaceCandidates(ctx, 'curved');
    const faceChoice = curved.find(c => c.value === values.face);
    const body = faceChoice ? ctx.bodies[faceChoice.bodyIndex] : undefined;
    if (!faceChoice || !body?.ref) {
      throw refusal('BAD_REFERENCE', '[TANGENT_PLANE_SURFACE] Select a cylindrical, conical, or spherical face.');
    }
    const mode = String(values.mode ?? 'angle');
    const flip = values.flip === 'flipped';
    const name = typeof values.name === 'string' && values.name.trim() ? values.name.trim() : undefined;
    const base = {
      kind: 'tangent-plane' as const,
      ...(name ? { name } : {}),
      source: { parent: bodyRefOf(body), faces: faceChoice.faceNames },
      ...(flip ? { flip: true } : {}),
    };

    if (mode === 'point') {
      const pointCandidates = collectPointCandidates(ctx);
      const picked = pointCandidates.find(c => c.value === values.pointSource);
      const referencePoint: PlanePointSource = picked
        ? picked.source
        : { kind: 'point', point: parsePoint3Text(values.pointText, 'Tangent plane point') };
      return withNode(ctx.doc, { ...base, referencePoint });
    }
    if (mode === 'parallel') {
      const planar = collectPlanarOptions(ctx, false);
      const parallelPlane = planar.resolve(String(values.parallel ?? ''));
      if (!parallelPlane) throw refusal('BAD_REFERENCE', 'Select a planar face or plane for parallel alignment.');
      return withNode(ctx.doc, { ...base, parallelPlane });
    }
    const angleDeg = typeof values.angleDeg === 'number' && Number.isFinite(values.angleDeg) ? values.angleDeg : 0;
    const elevationDeg = typeof values.elevationDeg === 'number' && Number.isFinite(values.elevationDeg) ? values.elevationDeg : 0;
    return withNode(ctx.doc, {
      ...base,
      angleDeg,
      ...(Math.abs(elevationDeg) > 0 ? { elevationDeg } : {}),
    });
  },
};

export const planeAtAngleCommand: Command = {
  id: 'plane-at-angle',
  label: 'Plane at angle',
  icon: 'cad-sketch',
  group: 'create',
  keywords: 'construction plane angle axis edge rotate tilted workplane datum',
  hint: 'Create a construction plane rotated about a linear edge or axis',
  available: () => ok,
  fields: (ctx): Field[] => {
    const axes = collectAxisCandidates(ctx);
    const planar = collectPlanarOptions(ctx, true);
    return [
      {
        key: 'axis',
        label: 'Edge / Axis',
        kind: 'choice',
        options: axes.map(a => ({ value: a.value, label: a.label })),
      },
      {
        key: 'angleDeg',
        label: 'Angle',
        kind: 'deg',
        min: -360,
        max: 360,
        step: 5,
      },
      {
        key: 'referencePlane',
        label: 'From plane',
        kind: 'choice',
        options: planar.options,
      },
      {
        key: 'flip',
        label: 'Direction',
        kind: 'choice',
        options: [{ value: 'forward', label: 'Forward (+angle)' }, { value: 'flipped', label: 'Reversed (−angle)' }],
      },
    ];
  },
  defaults: (ctx): Values => {
    const axes = collectAxisCandidates(ctx);
    const pickedRef = pickedFaceValue(ctx, 0, 'face') ?? 'auto';
    return {
      axis: axes[0]?.value ?? 'datum:x',
      angleDeg: 45,
      referencePlane: pickedRef,
      flip: 'forward',
    };
  },
  build: (ctx, values): StudioDoc => {
    const axes = collectAxisCandidates(ctx);
    const found = axes.find(a => a.value === values.axis);
    if (!found) throw refusal('BAD_REFERENCE', '[PLANE_AT_ANGLE_AXIS] Choose a linear edge or axis.');
    const angleDeg = typeof values.angleDeg === 'number' && Number.isFinite(values.angleDeg) ? values.angleDeg : Number(values.angleDeg);
    if (!Number.isFinite(angleDeg)) throw refusal('BAD_VALUE', 'Enter a finite rotation angle in degrees.');
    const planar = collectPlanarOptions(ctx, true);
    const referencePlane = planar.resolve(String(values.referencePlane ?? 'auto'));
    const flip = values.flip === 'flipped';
    const name = typeof values.name === 'string' && values.name.trim() ? values.name.trim() : undefined;
    return withNode(ctx.doc, {
      kind: 'plane-at-angle',
      ...(name ? { name } : {}),
      axis: found.source,
      angleDeg,
      ...(referencePlane ? { referencePlane } : {}),
      ...(flip ? { flip: true } : {}),
    });
  },
};

export const threePointPlaneCommand: Command = {
  id: 'three-point-plane',
  label: '3-point plane',
  icon: 'cad-sketch',
  group: 'create',
  keywords: 'construction plane three point vertex points triangle workplane datum',
  hint: 'Create a construction plane passing through three non-collinear vertices or points',
  available: () => ok,
  fields: (ctx): Field[] => {
    const candidates = collectPointCandidates(ctx);
    const mkOptions = [
      { value: 'custom', label: 'Custom X, Y, Z' },
      ...candidates.map(c => ({ value: c.value, label: c.label })),
    ];
    return [
      { key: 'p1Source', label: 'Point 1', kind: 'choice', options: mkOptions },
      { key: 'p1Text', label: 'P1 X, Y, Z', kind: 'text', maxLength: 64, when: v => v.p1Source === 'custom' },
      { key: 'p2Source', label: 'Point 2', kind: 'choice', options: mkOptions },
      { key: 'p2Text', label: 'P2 X, Y, Z', kind: 'text', maxLength: 64, when: v => v.p2Source === 'custom' },
      { key: 'p3Source', label: 'Point 3', kind: 'choice', options: mkOptions },
      { key: 'p3Text', label: 'P3 X, Y, Z', kind: 'text', maxLength: 64, when: v => v.p3Source === 'custom' },
      {
        key: 'flip',
        label: 'Normal',
        kind: 'choice',
        options: [{ value: 'forward', label: 'Default' }, { value: 'flipped', label: 'Flipped' }],
      },
    ];
  },
  defaults: (ctx): Values => {
    const candidates = collectPointCandidates(ctx);
    return {
      p1Source: candidates[0]?.value ?? 'custom',
      p1Text: '0, 0, 0',
      p2Source: candidates[1]?.value ?? 'custom',
      p2Text: '20, 0, 0',
      p3Source: candidates[2]?.value ?? 'custom',
      p3Text: '0, 20, 10',
      flip: 'forward',
    };
  },
  build: (ctx, values): StudioDoc => {
    const candidates = collectPointCandidates(ctx);
    const resolvePt = (srcVal: unknown, textVal: unknown, role: string): PlanePointSource => {
      const hit = candidates.find(c => c.value === srcVal);
      if (hit) return hit.source;
      return { kind: 'point', point: parsePoint3Text(textVal, role) };
    };
    const flip = values.flip === 'flipped';
    const name = typeof values.name === 'string' && values.name.trim() ? values.name.trim() : undefined;
    return withNode(ctx.doc, {
      kind: 'three-point-plane',
      ...(name ? { name } : {}),
      points: [
        resolvePt(values.p1Source, values.p1Text, 'Point 1'),
        resolvePt(values.p2Source, values.p2Text, 'Point 2'),
        resolvePt(values.p3Source, values.p3Text, 'Point 3'),
      ],
      ...(flip ? { flip: true } : {}),
    });
  },
};

export const midplaneCommand: Command = {
  id: 'midplane',
  label: 'Midplane',
  icon: 'cad-sketch',
  group: 'create',
  keywords: 'construction plane midplane bisect middle center symmetry two faces workplane datum',
  hint: 'Create a bisecting construction plane between two parallel or angled planar faces',
  available: () => ok,
  fields: (ctx): Field[] => {
    const planar = collectPlanarOptions(ctx, false);
    return [
      { key: 'faceA', label: 'First plane / face', kind: 'choice', options: planar.options },
      { key: 'faceB', label: 'Second plane / face', kind: 'choice', options: planar.options },
      {
        key: 'bisector',
        label: 'Bisector',
        kind: 'choice',
        options: [{ value: 'primary', label: 'Internal / primary' }, { value: 'alternate', label: 'Alternate (orthogonal)' }],
      },
      {
        key: 'flip',
        label: 'Normal',
        kind: 'choice',
        options: [{ value: 'forward', label: 'Default' }, { value: 'flipped', label: 'Flipped' }],
      },
    ];
  },
  defaults: (ctx): Values => {
    const planar = collectPlanarOptions(ctx, false);
    const p0 = pickedFaceValue(ctx, 0, 'face');
    const p1 = pickedFaceValue(ctx, 1, 'face');
    const first = p0 ?? planar.options[0]?.value ?? 'datum:xy';
    const second = p1 ?? planar.options.find(o => o.value !== first)?.value ?? 'datum:xz';
    return {
      faceA: first,
      faceB: second,
      bisector: 'primary',
      flip: 'forward',
    };
  },
  build: (ctx, values): StudioDoc => {
    const planar = collectPlanarOptions(ctx, false);
    const a = planar.resolve(String(values.faceA ?? ''));
    const b = planar.resolve(String(values.faceB ?? ''));
    if (!a || !b) throw refusal('BAD_REFERENCE', 'Select two planar faces or planes.');
    const alternate = values.bisector === 'alternate';
    const flip = values.flip === 'flipped';
    const name = typeof values.name === 'string' && values.name.trim() ? values.name.trim() : undefined;
    return withNode(ctx.doc, {
      kind: 'midplane',
      ...(name ? { name } : {}),
      a,
      b,
      ...(alternate ? { alternate: true } : {}),
      ...(flip ? { flip: true } : {}),
    });
  },
};

export const extendedConstructionPlaneCommands: readonly Command[] = [
  tangentPlaneCommand,
  planeAtAngleCommand,
  threePointPlaneCommand,
  midplaneCommand,
];

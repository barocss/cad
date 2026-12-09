// Studio commands for `offset-plane`, `tangent-plane`, `plane-at-angle`, `three-point-plane`, and `midplane`.
import type { Command, Ctx, Field, HandleSpec, Values } from './commands';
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
import { partBreps } from '../engine/evaluate';
import { bodyNodeOf, featureId } from '../doc/ids';
import { constructionPlaneIndices, evaluateConstructionPlaneNode } from '../engine/constructionPlanes';
import { refusal } from '../engine/refusal';
import { roundFaceAxis } from './measure';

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
  faceIndex: number;
  radius?: number;
  faceNames: string[];
  centroid: readonly [number, number, number];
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
        faceIndex: face.index,
        radius: face.radius,
        faceNames: names,
        centroid: face.centroid,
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
  for (let i = 0; i < (ctx.selection.vertices?.length ?? 0); i++) {
    const v = ctx.selection.vertices![i];
    const pLabel = v.at.map(x => Math.round(x * 1000) / 1000).join(', ');
    const isCloud = ctx.bodies[v.body]?.family === 'point-cloud';
    out.push({
      value: `picked-vertex:${i}`,
      label: `${isCloud ? 'Scan point' : 'Picked point'} ${i + 1} (${pLabel})`,
      source: { kind: 'point', point: [v.at[0], v.at[1], v.at[2]] },
    });
  }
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

function formatPoint3Text(point: readonly [number, number, number]): string {
  return point.map(v => Number(v.toFixed(4))).join(', ');
}

function pickedHitPoint(
  ctx: Ctx,
  hit: { face: { body: number; face: number } | null; edge: { body: number; edge: number } | null; vertex?: { body: number; at: readonly [number, number, number] } | null },
): [number, number, number] | null {
  if (hit.vertex) return [hit.vertex.at[0], hit.vertex.at[1], hit.vertex.at[2]];
  if (hit.edge) {
    const edge = ctx.bodies[hit.edge.body]?.mesh.edges[hit.edge.edge];
    if (edge) return [edge.a[0], edge.a[1], edge.a[2]];
  }
  if (hit.face) {
    const face = ctx.bodies[hit.face.body]?.mesh.faces[hit.face.face];
    if (face) return [face.centroid[0], face.centroid[1], face.centroid[2]];
  }
  return null;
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
  onPick: (ctx, values, hit) => {
    const pt = pickedHitPoint(ctx, hit);
    if (!pt) return null;
    return { ...values, mode: 'point', pointSource: 'custom', pointText: formatPoint3Text(pt) };
  },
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
  handles: (ctx, values): HandleSpec[] => {
    if ((values.mode ?? 'angle') !== 'angle') return [];
    const curved = collectFaceCandidates(ctx, 'curved');
    const faceChoice = curved.find(c => c.value === values.face) ?? curved[0];
    const body = faceChoice ? ctx.bodies[faceChoice.bodyIndex] : undefined;
    if (!faceChoice || !body) return [];
    const axInfo = roundFaceAxis(body.mesh, faceChoice.faceIndex);
    const axisDir: [number, number, number] = axInfo ? [axInfo.dir[0], axInfo.dir[1], axInfo.dir[2]] : [0, 0, 1];
    const centre: [number, number, number] = axInfo
      ? [axInfo.point[0], axInfo.point[1], axInfo.point[2]]
      : [faceChoice.centroid[0], faceChoice.centroid[1], faceChoice.centroid[2]];
    const sign = values.flip === 'flipped' ? -1 : 1;
    const ax: [number, number, number] = [axisDir[0] * sign, axisDir[1] * sign, axisDir[2] * sign];
    const ref: [number, number, number] = Math.abs(ax[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const uRaw: [number, number, number] = [
      ref[1] * ax[2] - ref[2] * ax[1],
      ref[2] * ax[0] - ref[0] * ax[2],
      ref[0] * ax[1] - ref[1] * ax[0],
    ];
    const uLen = Math.hypot(uRaw[0], uRaw[1], uRaw[2]);
    if (uLen < 1e-6) return [];
    const u: [number, number, number] = [uRaw[0] / uLen, uRaw[1] / uLen, uRaw[2] / uLen];
    const v: [number, number, number] = [
      ax[1] * u[2] - ax[2] * u[1],
      ax[2] * u[0] - ax[0] * u[2],
      ax[0] * u[1] - ax[1] * u[0],
    ];
    const deg = Number(values.angleDeg ?? 0);
    const rad = (Number.isFinite(deg) ? deg : 0) * (Math.PI / 180);
    const r = Math.max(14, (faceChoice.radius ?? 10) + 6);
    const c = Math.cos(rad), s = Math.sin(rad);
    const from: [number, number, number] = [
      centre[0] + r * (u[0] * c + v[0] * s),
      centre[1] + r * (u[1] * c + v[1] * s),
      centre[2] + r * (u[2] * c + v[2] * s),
    ];
    return [{
      key: 'angleDeg',
      at: from,
      dir: ax,
      min: -360,
      max: 360,
      step: 15,
      arc: { centre, axis: ax, from, worldPlane: true },
    }];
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
  handles: (ctx, values): HandleSpec[] => {
    const axisVal = String(values.axis ?? '');
    let centre: [number, number, number] = [0, 0, 0];
    let axisDir: [number, number, number] | null = null;
    if (axisVal === 'datum:x') axisDir = [1, 0, 0];
    else if (axisVal === 'datum:y') axisDir = [0, 1, 0];
    else if (axisVal === 'datum:z') axisDir = [0, 0, 1];
    else if (axisVal.startsWith('edge:')) {
      const rest = axisVal.slice(5);
      const colon = rest.indexOf(':');
      const bIdx = Number(rest.slice(0, colon));
      const eName = rest.slice(colon + 1);
      const edge = ctx.bodies[bIdx]?.mesh.edges.find(e => e.names.includes(eName));
      if (edge) {
        const dx = edge.b[0] - edge.a[0];
        const dy = edge.b[1] - edge.a[1];
        const dz = edge.b[2] - edge.a[2];
        const len = Math.hypot(dx, dy, dz);
        if (len > 1e-6) {
          centre = [
            0.5 * (edge.a[0] + edge.b[0]),
            0.5 * (edge.a[1] + edge.b[1]),
            0.5 * (edge.a[2] + edge.b[2]),
          ];
          axisDir = [dx / len, dy / len, dz / len];
        }
      }
    }
    if (!axisDir) return [];
    const sign = values.flip === 'flipped' ? -1 : 1;
    const ax: [number, number, number] = [axisDir[0] * sign, axisDir[1] * sign, axisDir[2] * sign];
    // Pick a stable vector perpendicular to the axis, rotated by current angleDeg.
    const ref: [number, number, number] = Math.abs(ax[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const uRaw: [number, number, number] = [
      ref[1] * ax[2] - ref[2] * ax[1],
      ref[2] * ax[0] - ref[0] * ax[2],
      ref[0] * ax[1] - ref[1] * ax[0],
    ];
    const uLen = Math.hypot(uRaw[0], uRaw[1], uRaw[2]);
    if (uLen < 1e-6) return [];
    const u: [number, number, number] = [uRaw[0] / uLen, uRaw[1] / uLen, uRaw[2] / uLen];
    const v: [number, number, number] = [
      ax[1] * u[2] - ax[2] * u[1],
      ax[2] * u[0] - ax[0] * u[2],
      ax[0] * u[1] - ax[1] * u[0],
    ];
    const deg = Number(values.angleDeg ?? 45);
    const rad = (Number.isFinite(deg) ? deg : 45) * (Math.PI / 180);
    const r = 18;
    const c = Math.cos(rad), s = Math.sin(rad);
    const from: [number, number, number] = [
      centre[0] + r * (u[0] * c + v[0] * s),
      centre[1] + r * (u[1] * c + v[1] * s),
      centre[2] + r * (u[2] * c + v[2] * s),
    ];
    return [{
      key: 'angleDeg',
      at: from,
      dir: ax,
      min: -360,
      max: 360,
      step: 5,
      arc: { centre, axis: ax, from, worldPlane: true },
    }];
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
  keywords: 'construction plane three point vertex points triangle workplane datum scan point cloud',
  hint: 'Create a construction plane passing through three non-collinear vertices or scan points',
  available: () => ok,
  fields: (ctx): Field[] => {
    const candidates = collectPointCandidates(ctx);
    const mkOptions = [
      { value: 'custom', label: 'Custom / Picked X, Y, Z' },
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
  steps: (_ctx, values) => [
    { label: 'Point 1', text: values.p1Source === 'custom' ? String(values.p1Text || 'Click scan point or vertex') : String(values.p1Source), done: values.p1Source !== 'custom' || !!String(values.p1Text || '').trim() },
    { label: 'Point 2', text: values.p2Source === 'custom' ? String(values.p2Text || 'Click scan point or vertex') : String(values.p2Source), done: values.p2Source !== 'custom' || !!String(values.p2Text || '').trim() },
    { label: 'Point 3', text: values.p3Source === 'custom' ? String(values.p3Text || 'Click scan point or vertex') : String(values.p3Source), done: values.p3Source !== 'custom' || !!String(values.p3Text || '').trim() },
  ],
  onPick: (ctx, values, hit) => {
    const pt = pickedHitPoint(ctx, hit);
    if (!pt) return null;
    const rawSlot = Number(values.pickSlot ?? 0);
    const slot = Number.isInteger(rawSlot) && rawSlot >= 0 && rawSlot <= 2 ? rawSlot : 0;
    const keySource = slot === 0 ? 'p1Source' : slot === 1 ? 'p2Source' : 'p3Source';
    const keyText = slot === 0 ? 'p1Text' : slot === 1 ? 'p2Text' : 'p3Text';
    return {
      ...values,
      [keySource]: 'custom',
      [keyText]: formatPoint3Text(pt),
      pickSlot: (slot + 1) % 3,
    };
  },
  defaults: (ctx): Values => {
    const candidates = collectPointCandidates(ctx);
    const picked = ctx.selection.vertices ?? [];
    const p1 = picked[0]?.at ? formatPoint3Text(picked[0].at) : '0, 0, 0';
    const p2 = picked[1]?.at ? formatPoint3Text(picked[1].at) : '20, 0, 0';
    const p3 = picked[2]?.at ? formatPoint3Text(picked[2].at) : '0, 20, 10';
    return {
      p1Source: picked[0] ? 'custom' : candidates[0]?.value ?? 'custom',
      p1Text: p1,
      p2Source: picked[1] ? 'custom' : candidates[1]?.value ?? 'custom',
      p2Text: p2,
      p3Source: picked[2] ? 'custom' : candidates[2]?.value ?? 'custom',
      p3Text: p3,
      pickSlot: picked.length >= 3 ? 0 : picked.length,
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

function resolveCommandPoint(ctx: Ctx, srcVal: unknown, textVal: unknown, role: string): [number, number, number] {
  const candidates = collectPointCandidates(ctx);
  const hit = candidates.find(c => c.value === srcVal);
  if (hit) {
    if (hit.source.kind === 'point') {
      return [
        typeof hit.source.point[0] === 'number' ? hit.source.point[0] : 0,
        typeof hit.source.point[1] === 'number' ? hit.source.point[1] : 0,
        typeof hit.source.point[2] === 'number' ? hit.source.point[2] : 0,
      ];
    }
    const parts = /edge-end:(\d+):([^:]+):(start|end)/.exec(hit.value);
    if (parts) {
      const edge = ctx.bodies[Number(parts[1])]?.mesh.edges.find(e => e.names.includes(parts[2]));
      if (edge) {
        const pt = parts[3] === 'end' ? edge.b : edge.a;
        return [pt[0], pt[1], pt[2]];
      }
    }
    if (hit.source.kind === 'skeleton-point') {
      const skel = ctx.doc.nodes[hit.source.skeleton];
      const pt = skel?.kind === 'skeleton' ? skel.points[hit.source.point] : undefined;
      if (pt) return [Number(pt[0]) || 0, Number(pt[1]) || 0, Number(pt[2]) || 0];
    }
  }
  return parsePoint3Text(textVal, role);
}

export const constructPointCommand: Command = {
  id: 'construct-point',
  label: 'Construct point',
  icon: 'cad-sketch',
  group: 'create',
  keywords: 'construct point datum vertex scan point cloud reference',
  hint: 'Create a 3D construction point by snapping to a scan point, vertex, or typed coordinates',
  available: () => ok,
  fields: (ctx): Field[] => {
    const candidates = collectPointCandidates(ctx);
    return [
      { key: 'pointSource', label: 'Point', kind: 'choice', options: [{ value: 'custom', label: 'Custom / Picked X, Y, Z' }, ...candidates.map(c => ({ value: c.value, label: c.label }))] },
      { key: 'pointText', label: 'X, Y, Z (mm)', kind: 'text', maxLength: 64, when: v => v.pointSource === 'custom' },
      { key: 'name', label: 'Name', kind: 'text', maxLength: 48 },
    ];
  },
  steps: (_ctx, values) => [
    { label: 'Point', text: values.pointSource === 'custom' ? String(values.pointText || 'Click scan point or vertex') : String(values.pointSource), done: true },
  ],
  onPick: (ctx, values, hit) => {
    const pt = pickedHitPoint(ctx, hit);
    if (!pt) return null;
    return { ...values, pointSource: 'custom', pointText: formatPoint3Text(pt) };
  },
  defaults: (ctx): Values => {
    const first = ctx.selection.vertices?.[0]?.at;
    return {
      pointSource: 'custom',
      pointText: first ? formatPoint3Text(first) : '0, 0, 0',
      name: '',
    };
  },
  build: (ctx, values): StudioDoc => {
    const pt = resolveCommandPoint(ctx, values.pointSource, values.pointText, 'Construct point');
    const count = ctx.doc.nodes.filter(n => n.kind === 'skeleton').length + 1;
    const name = typeof values.name === 'string' && values.name.trim() ? values.name.trim() : `Point ${count}`;
    return withNode(ctx.doc, {
      kind: 'skeleton',
      name,
      points: [pt],
      segments: [],
    });
  },
};

export const constructAxisCommand: Command = {
  id: 'construct-axis',
  label: 'Construct axis',
  icon: 'cad-sketch',
  group: 'create',
  keywords: 'construct axis datum line two points scan point cloud reference',
  hint: 'Create a 3D construction axis passing through two snapped scan points or vertices',
  available: () => ok,
  fields: (ctx): Field[] => {
    const candidates = collectPointCandidates(ctx);
    const options = [{ value: 'custom', label: 'Custom / Picked X, Y, Z' }, ...candidates.map(c => ({ value: c.value, label: c.label }))];
    return [
      { key: 'p1Source', label: 'Start point', kind: 'choice', options },
      { key: 'p1Text', label: 'P1 X, Y, Z', kind: 'text', maxLength: 64, when: v => v.p1Source === 'custom' },
      { key: 'p2Source', label: 'End point', kind: 'choice', options },
      { key: 'p2Text', label: 'P2 X, Y, Z', kind: 'text', maxLength: 64, when: v => v.p2Source === 'custom' },
      { key: 'name', label: 'Name', kind: 'text', maxLength: 48 },
    ];
  },
  steps: (_ctx, values) => [
    { label: 'Start point', text: values.p1Source === 'custom' ? String(values.p1Text || 'Click start point') : String(values.p1Source), done: values.p1Source !== 'custom' || !!String(values.p1Text || '').trim() },
    { label: 'End point', text: values.p2Source === 'custom' ? String(values.p2Text || 'Click end point') : String(values.p2Source), done: values.p2Source !== 'custom' || !!String(values.p2Text || '').trim() },
  ],
  onPick: (ctx, values, hit) => {
    const pt = pickedHitPoint(ctx, hit);
    if (!pt) return null;
    const slot = Number(values.pickSlot ?? 0) % 2;
    return {
      ...values,
      [slot === 0 ? 'p1Source' : 'p2Source']: 'custom',
      [slot === 0 ? 'p1Text' : 'p2Text']: formatPoint3Text(pt),
      pickSlot: (slot + 1) % 2,
    };
  },
  defaults: (ctx): Values => {
    const picked = ctx.selection.vertices ?? [];
    return {
      p1Source: 'custom',
      p1Text: picked[0]?.at ? formatPoint3Text(picked[0].at) : '0, 0, 0',
      p2Source: 'custom',
      p2Text: picked[1]?.at ? formatPoint3Text(picked[1].at) : '0, 0, 20',
      pickSlot: picked.length >= 2 ? 0 : picked.length,
      name: '',
    };
  },
  build: (ctx, values): StudioDoc => {
    const p1 = resolveCommandPoint(ctx, values.p1Source, values.p1Text, 'Start point');
    const p2 = resolveCommandPoint(ctx, values.p2Source, values.p2Text, 'End point');
    if (Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]) < 1e-6) {
      throw refusal('BAD_VALUE', 'Construct axis requires two distinct 3D points.');
    }
    const count = ctx.doc.nodes.filter(n => n.kind === 'skeleton').length + 1;
    const name = typeof values.name === 'string' && values.name.trim() ? values.name.trim() : `Axis ${count}`;
    return withNode(ctx.doc, {
      kind: 'skeleton',
      name,
      points: [p1, p2],
      segments: [[0, 1]],
    });
  },
};

function resolvePlanarOriginAndNormal(
  ctx: Ctx,
  value: string,
): { origin: [number, number, number]; normal: [number, number, number] } | null {
  if (value === 'datum:xy') return { origin: [...DATUM_PLANES.xy.origin], normal: [...DATUM_PLANES.xy.normal] };
  if (value === 'datum:xz') return { origin: [...DATUM_PLANES.xz.origin], normal: [...DATUM_PLANES.xz.normal] };
  if (value === 'datum:yz') return { origin: [...DATUM_PLANES.yz.origin], normal: [...DATUM_PLANES.yz.normal] };
  if (value.startsWith('plane:')) {
    const idx = Number(value.slice(6));
    if (Number.isInteger(idx)) {
      try {
        const breps = new Map<string, ReturnType<typeof partBreps>[number]['brep']>();
        for (const b of partBreps(ctx.doc)) {
          const ref = bodyNodeOf(ctx.doc.nodes, b.key);
          const fid = ref ? featureId(ctx.doc.nodes, ref.node) : b.key;
          breps.set(fid, b.brep);
        }
        const res = evaluateConstructionPlaneNode(ctx.doc, idx, undefined, breps);
        return { origin: [...res.plane.origin], normal: [...res.plane.normal] };
      } catch {
        return null;
      }
    }
  }
  if (value.startsWith('face:')) {
    const rawKey = value.slice(5);
    const hit = collectFaceCandidates(ctx, 'plane').find(p => p.value === rawKey);
    if (hit) {
      const len = Math.hypot(hit.normal[0], hit.normal[1], hit.normal[2]);
      if (len > 1e-9) {
        return {
          origin: [hit.centroid[0], hit.centroid[1], hit.centroid[2]],
          normal: [hit.normal[0] / len, hit.normal[1] / len, hit.normal[2] / len],
        };
      }
    }
  }
  return null;
}

export const offsetPlaneCommand: Command = {
  id: 'offset-plane',
  label: 'Offset plane',
  icon: 'cad-sketch',
  group: 'create',
  keywords: 'construction plane offset parallel distance face workplane datum',
  hint: 'Create a construction plane offset parallel to a planar face, datum plane, or existing construction plane',
  available: () => ok,
  onPick: (ctx, values, hit) => {
    if (!hit.face) return null;
    const body = ctx.bodies[hit.face.body];
    const face = body?.mesh.faces[hit.face.face];
    if (!body?.ref || !face || face.facet || face.kind !== 'plane') return null;
    const name = face.nativeFaces?.[0]?.name ?? face.nativePlaneName ?? face.name;
    if (!name || name.includes('+')) return null;
    return { ...values, source: `face:${hit.face.body}:${name}` };
  },
  fields: (ctx): Field[] => {
    const planar = collectPlanarOptions(ctx, false);
    return [
      {
        key: 'source',
        label: 'Reference plane / face',
        kind: 'choice',
        options: planar.options,
      },
      {
        key: 'offset',
        label: 'Offset',
        kind: 'mm',
        min: -500,
        max: 500,
        step: 1,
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
    const picked = pickedFaceValue(ctx, 0, 'face');
    return {
      source: picked ?? 'datum:xy',
      offset: 20,
      flip: 'forward',
    };
  },
  handles: (ctx, values): HandleSpec[] => {
    const frame = resolvePlanarOriginAndNormal(ctx, String(values.source ?? 'datum:xy'));
    if (!frame) return [];
    const offset = Number(values.offset ?? 0);
    if (!Number.isFinite(offset)) return [];
    const sign = values.flip === 'flipped' ? -1 : 1;
    const dir: [number, number, number] = [
      frame.normal[0] * sign,
      frame.normal[1] * sign,
      frame.normal[2] * sign,
    ];
    const at: [number, number, number] = [
      frame.origin[0] + dir[0] * offset,
      frame.origin[1] + dir[1] * offset,
      frame.origin[2] + dir[2] * offset,
    ];
    return [{
      key: 'offset',
      at,
      dir,
      min: -500,
      max: 500,
      step: 1,
    }];
  },
  build: (ctx, values): StudioDoc => {
    const planar = collectPlanarOptions(ctx, false);
    const source = planar.resolve(String(values.source ?? ''));
    if (!source) throw refusal('BAD_REFERENCE', 'Select a planar face, datum plane, or construction plane.');
    const offset = typeof values.offset === 'number' && Number.isFinite(values.offset) ? values.offset : Number(values.offset);
    if (!Number.isFinite(offset)) throw refusal('BAD_VALUE', 'Enter a finite offset distance in mm.');
    const flip = values.flip === 'flipped';
    const name = typeof values.name === 'string' && values.name.trim() ? values.name.trim() : undefined;
    return withNode(ctx.doc, {
      kind: 'offset-plane',
      ...(name ? { name } : {}),
      source,
      offset,
      ...(flip ? { flip: true } : {}),
    });
  },
};

export const extendedConstructionPlaneCommands: readonly Command[] = [
  offsetPlaneCommand,
  tangentPlaneCommand,
  planeAtAngleCommand,
  threePointPlaneCommand,
  midplaneCommand,
  constructPointCommand,
  constructAxisCommand,
];

// Studio command for creating a `plane-along-path` construction plane along any 2D/3D curve, sketch, skeleton, or B-rep edge.
import { CadPartLimits } from '@barocss/cad';
import { withNode } from '../doc/graph';
import { bodyNodeOf, featureId } from '../doc/ids';
import { featureLabel } from '../doc/labels';
import type { ModelNode, PlaneAlongPathSource } from '../doc/types';
import { geometryOf } from '../engine/directModel';
import { partBreps } from '../engine/evaluate';
import { evaluatePlaneAlongPathNode } from '../engine/planeAlongPath';
import { refusal } from '../engine/refusal';
import { refOf } from './bodyRef';
import type { Command, Ctx, HandleSpec } from './commands';

const ok = { ok: true as const };
const no = (reason: string) => ({ ok: false as const, reason });

export interface PathCandidate {
  readonly value: string;
  readonly label: string;
  readonly source: PlaneAlongPathSource;
}

/** Collect eligible curve paths from the current selection and document (edges, direct curves, sketches, skeletons). */
export function planeAlongPathCandidates(ctx: Ctx): PathCandidate[] {
  const out: PathCandidate[] = [];

  // 1. Selected B-rep edge(s)
  if (ctx.selection.edges.length === 1) {
    const pick = ctx.selection.edges[0];
    const body = ctx.bodies[pick.body];
    const edge = body?.mesh.edges[pick.edge];
    const edgeName = edge?.names.find(name => name && !name.includes('+'));
    if (body?.ref && edgeName) {
      out.push({
        value: `edge:${pick.body}:${edgeName}`,
        label: `Selected edge (${edgeName})`,
        source: { kind: 'edge', parent: refOf(body), edge: edgeName },
      });
    }
  }

  // 2. Direct geometry curves (selected first, then all visible direct curves)
  const selectedDirect = new Set(ctx.direct ?? []);
  const directObjects = ctx.doc.direct?.objects ?? [];
  const orderedDirect = [
    ...directObjects.filter(o => selectedDirect.has(o.id)),
    ...directObjects.filter(o => !selectedDirect.has(o.id) && !o.hidden),
  ];
  for (const obj of orderedDirect) {
    try {
      if (ctx.doc.direct && geometryOf(ctx.doc.direct, obj).kind === 'curve') {
        out.push({
          value: `direct:${obj.id}`,
          label: `Curve · ${obj.name}`,
          source: { kind: 'direct', objectId: obj.id },
        });
      }
    } catch {
      // Ignore unreadable direct objects.
    }
  }

  // 3. Sketches (selected first, then active sketches)
  const selectedSketches = new Set(ctx.selection.sketches ?? []);
  const sketchIndices = ctx.doc.nodes.flatMap((n, i) => (n.kind === 'sketch' && !n.suppressed && n.profile !== 'band' ? [i] : []));
  const orderedSketches = [
    ...sketchIndices.filter(i => selectedSketches.has(i)),
    ...sketchIndices.filter(i => !selectedSketches.has(i)),
  ];
  for (const idx of orderedSketches) {
    out.push({
      value: `sketch:${idx}`,
      label: `Sketch ${idx + 1} (${featureLabel(ctx.doc.nodes[idx], idx, ctx.doc.nodes)})`,
      source: { kind: 'sketch', sketch: idx },
    });
  }

  // 4. 3D Skeletons
  for (let i = 0; i < ctx.doc.nodes.length; i++) {
    const n = ctx.doc.nodes[i];
    if (n.kind === 'skeleton' && !n.suppressed && n.segments.length > 0) {
      out.push({
        value: `skeleton:${i}`,
        label: featureLabel(n, i, ctx.doc.nodes),
        source: { kind: 'skeleton', skeleton: i },
      });
    }
  }

  return out;
}

export const planeAlongPathCommand: Command = {
  id: 'plane-along-path',
  label: 'Plane along path',
  icon: 'cad-sketch',
  group: 'create',
  hint: 'Create a construction plane perpendicular to a 2D/3D curve, sketch, skeleton, or B-rep edge using a stable Rotation-Minimizing Frame (RMF)',
  keywords: 'construction plane workplane datum along path curve edge normal rmf perpendicular section',
  available: ctx =>
    planeAlongPathCandidates(ctx).length > 0
      ? ok
      : no('Select a B-rep edge or curve, or create a sketch/skeleton/curve first.'),
  fields: ctx => {
    const candidates = planeAlongPathCandidates(ctx);
    return [
      {
        key: 'path',
        label: 'Path',
        kind: 'choice',
        options: candidates.map(c => ({ value: c.value, label: c.label })),
      },
      {
        key: 'mode',
        label: 'Position by',
        kind: 'choice',
        options: [
          { value: 'ratio', label: 'Ratio (0–1)' },
          { value: 'distance', label: 'Distance (mm)' },
        ],
      },
      {
        key: 't',
        label: 'Ratio t',
        kind: 'number',
        min: 0,
        max: 1,
        step: 0.05,
        when: v => v.mode !== 'distance',
      },
      {
        key: 'distanceMm',
        label: 'Distance',
        kind: 'mm',
        min: 0,
        max: CadPartLimits.length,
        when: v => v.mode === 'distance',
      },
      {
        key: 'fromEnd',
        label: 'Measure from',
        kind: 'choice',
        options: [
          { value: 'start', label: 'Start' },
          { value: 'end', label: 'End' },
        ],
      },
      {
        key: 'flip',
        label: 'Normal',
        kind: 'choice',
        options: [
          { value: 'forward', label: 'Along tangent (+T)' },
          { value: 'flipped', label: 'Flipped (−T)' },
        ],
      },
    ];
  },
  defaults: ctx => {
    const first = planeAlongPathCandidates(ctx)[0];
    return {
      path: first?.value ?? '',
      mode: 'ratio',
      t: 0.5,
      distanceMm: 10,
      fromEnd: 'start',
      flip: 'forward',
    };
  },
  onPick: (ctx, values, hit) => {
    if (!hit.edge) return null;
    const body = ctx.bodies[hit.edge.body];
    const edge = body?.mesh.edges[hit.edge.edge];
    const edgeName = edge?.names.find(name => name && !name.includes('+'));
    if (!body?.ref || !edgeName) return null;
    return { ...values, path: `edge:${hit.edge.body}:${edgeName}` };
  },
  handles: (ctx, v): HandleSpec[] => {
    const candidate = planeAlongPathCandidates(ctx).find(c => c.value === v.path);
    if (!candidate) return [];
    try {
      const previewDoc = planeAlongPathCommand.build?.(ctx, v);
      if (!previewDoc) return [];
      let breps: Map<string, ReturnType<typeof partBreps>[number]['brep']> | undefined;
      if (candidate.source.kind === 'edge') {
        breps = new Map();
        for (const b of partBreps(ctx.doc)) {
          const ref = bodyNodeOf(ctx.doc.nodes, b.key);
          const fid = ref ? featureId(ctx.doc.nodes, ref.node) : b.key;
          breps.set(fid, b.brep);
        }
      }
      const evaluated = evaluatePlaneAlongPathNode(previewDoc, previewDoc.nodes.length - 1, undefined, breps);
      const n = evaluated.plane.normal;
      const sign = (v.fromEnd === 'end' ? -1 : 1) * (v.flip === 'flipped' ? -1 : 1);
      const dir: [number, number, number] = [n[0] * sign, n[1] * sign, n[2] * sign];
      const at: [number, number, number] = [evaluated.plane.origin[0], evaluated.plane.origin[1], evaluated.plane.origin[2]];
      if (v.mode === 'distance') {
        return [{
          key: 'distanceMm',
          at,
          dir,
          min: 0,
          max: Math.max(0.1, evaluated.totalLength),
          step: 1,
        }];
      }
      return [{
        key: 't',
        at,
        dir,
        scale: evaluated.totalLength > 1e-6 ? 1 / evaluated.totalLength : 0.01,
        min: 0,
        max: 1,
        step: 0.05,
        unit: '',
      }];
    } catch {
      return [];
    }
  },
  steps: (ctx, v) => {
    const candidate = planeAlongPathCandidates(ctx).find(c => c.value === v.path);
    const loc = v.mode === 'distance' ? `${v.distanceMm} mm` : `t = ${v.t}`;
    return [
      { label: 'Path', text: candidate ? candidate.label : 'choose a path curve or edge', done: !!candidate },
      { label: 'Station', text: `${loc}${v.fromEnd === 'end' ? ' from end' : ''}${v.flip === 'flipped' ? ' · flipped' : ''}`, done: true },
    ];
  },
  build: (ctx, v) => {
    const candidate = planeAlongPathCandidates(ctx).find(c => c.value === v.path);
    if (!candidate) throw refusal('BAD_REFERENCE', 'Plane along path: choose a valid path curve or edge.');
    const fromEnd = v.fromEnd === 'end';
    const flip = v.flip === 'flipped';
    let node: ModelNode;
    if (v.mode === 'distance') {
      const distanceMm = Number(v.distanceMm);
      if (!Number.isFinite(distanceMm) || distanceMm < 0 || distanceMm > CadPartLimits.length) {
        throw refusal('VALUE', `Plane along path: distance must be between 0 and ${CadPartLimits.length} mm.`);
      }
      node = {
        kind: 'plane-along-path',
        source: candidate.source,
        distanceMm,
        ...(fromEnd ? { fromEnd: true } : {}),
        ...(flip ? { flip: true } : {}),
      };
    } else {
      const t = Number(v.t);
      if (!Number.isFinite(t) || t < 0 || t > 1) {
        throw refusal('VALUE', 'Plane along path: ratio t must be between 0 and 1.');
      }
      node = {
        kind: 'plane-along-path',
        source: candidate.source,
        t,
        ...(fromEnd ? { fromEnd: true } : {}),
        ...(flip ? { flip: true } : {}),
      };
    }
    return withNode(ctx.doc, node);
  },
};

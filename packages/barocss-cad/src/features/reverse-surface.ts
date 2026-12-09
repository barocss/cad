// Surface Reverse Normal (layer 3 feature — Flip):
// Inverts the normal orientation of every face in an open sheet B-rep (flipping face sense and
// reversing loop coedge order & senses) while preserving exact manifold edge sharing and strict
// B-rep validity so downstream Thicken (Normal), Offset Surface, and Trim act on the opposite side.
import { KernelError } from '../core/barocss-error.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import {
  buildBrep, checkBrep,
  type Brep, type BrepFaceInput, type BrepLoopInput,
} from '../brep/brep-core.js';
import {
  normalizeBrepEdgeNames,
  type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import type { Point } from '../types.js';

export interface ReverseSurfaceSheetOptions {
  readonly id?: string;
  readonly brep: Brep;
  readonly tolerance?: number;
}

export interface ReverseSurfaceSheetReport {
  readonly flippedFaceCount: number;
  readonly edgeCount: number;
}

export interface ReverseSurfaceSheetResult {
  readonly brep: Brep;
  readonly report: ReverseSurfaceSheetReport;
}

export class ReverseSurfaceError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY', detail: string) {
    super(`reverse surface: ${detail}`, { code: refusal });
    this.name = 'ReverseSurfaceError';
  }
}

/**
 * Reverses the normal orientation of every face in an open sheet B-rep.
 * Refuses closed solids (which must maintain outward normals).
 */
export function reverseSurfaceSheet(options: ReverseSurfaceSheetOptions): ReverseSurfaceSheetResult {
  const id = options.id ?? 'reverse_surface';
  const src = options.brep;
  if (!src.bodies.length || !src.faces.length) {
    throw new ReverseSurfaceError('INPUT', 'target body has no faces to flip');
  }
  if (src.bodies.some(b => b.kind === 'solid')) {
    throw new ReverseSurfaceError('INPUT', 'reverse normal applies to open sheet surfaces, not closed solids');
  }

  const allPts = src.vertices.map(v => v.point);
  const tol = options.tolerance ?? linearToleranceMM(geometryScaleMM(allPts));

  const loopById = new Map(src.loops.map(l => [l.id, l]));
  const coedgeById = new Map(src.coedges.map(c => [c.id, c]));

  const vertices: BrepVertexInput[] = src.vertices.map(v => ({
    id: v.id,
    point: [v.point[0], v.point[1], v.point[2]] as Point,
    tolerance: v.tolerance,
  }));
  const edges: BrepEdgeInput[] = src.edges.map(e => ({
    id: e.id,
    ...(e.name ? { name: e.name } : {}),
    curve: e.curve,
    vertices: [e.vertices[0], e.vertices[1]],
    tolerance: e.tolerance,
  }));

  const faceById = new Map(src.faces.map(f => [f.id, f]));
  const shellById = new Map(src.shells.map(s => [s.id, s]));

  const bodies: BrepBodyInput[] = src.bodies.map((b, bi) => ({
    id: `${id}_sheet_${bi}`,
    kind: 'sheet',
    shells: b.shells.map((sid, si) => {
      const sh = shellById.get(sid)!;
      const faces: BrepFaceInput[] = sh.faces.map(fid => {
        const f = faceById.get(fid)!;
        const loops: BrepLoopInput[] = f.loops.map(lid => {
          const lp = loopById.get(lid)!;
          return {
            kind: lp.kind,
            uses: [...lp.coedges].reverse().map(cid => {
              const ce = coedgeById.get(cid)!;
              return {
                edge: ce.edge,
                sense: ce.sense === 'forward' ? 'reversed' : 'forward',
                ...(ce.pcurve ? { pcurve: ce.pcurve } : {}),
              };
            }),
          };
        });
        return {
          id: f.id,
          ...(f.name ? { name: f.name } : {}),
          surface: f.surface,
          sense: f.sense === 'forward' ? 'reversed' : 'forward',
          loops,
        };
      });
      return {
        id: `${id}_shell_${bi}_${si}`,
        closed: sh.closed,
        faces,
      };
    }),
  }));

  const brep = buildBrep({
    source: { family: 'reverse-surface', id },
    vertices,
    edges,
    bodies,
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);

  const chk = checkBrep(brep, { strict: true });
  if (!chk.valid) {
    throw new ReverseSurfaceError('GEOMETRY', `reversed surface failed strict B-rep check: ${chk.issues[0] ?? 'invalid B-rep'}`);
  }

  return {
    brep,
    report: {
      flippedFaceCount: brep.faces.length,
      edgeCount: brep.edges.length,
    },
  };
}

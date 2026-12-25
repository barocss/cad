// Internal logical metadata preparation accounting; not a V8 heap or CPU-time guarantee.
import type { Brep } from './brep-core.js';
import type { BrepMesh, NativeMeshPreparationGuard, NativeMeshPreparationKind } from './brep-tessellate.js';
import { NativeProbeInvariantError, NativeProbePreparationCapacity } from './brep-hidden-native-probe-budget.js';
import { indexById } from '../core/kernel-ssot-utils.js';
import { clamp } from '../core/vec3.js';

const LIMIT = 16 * 1024 * 1024, RECORDS = 16384, REFERENCES = 32768, SEGMENTS = 65536, ID = 256;
export class NativeMeshPreparationCapacity extends NativeProbePreparationCapacity {
  constructor(detail: string) { super(detail); this.name = 'NativeMeshPreparationCapacity'; }
}
function capacity(condition: boolean, detail: string): asserts condition { if (!condition) throw new NativeMeshPreparationCapacity(detail); }
function source(condition: unknown, detail: string): asserts condition { if (!condition) throw new NativeProbeInvariantError(detail); }
function integer(x: number): boolean { return Number.isSafeInteger(x) && x >= 0; }
export function createNativeMeshPreparationAccount(chargePreparation: (count: number) => void) {
  let retained = 0, working = 0, preparations = 0;
  return {
    snapshot() { return Object.freeze({ retainedLogicalBytes: retained, workingLogicalBytes: working, preparations, limit: LIMIT }); },
    prepare(body: Brep, ordinary: BrepMesh, quality: number) {
      source(working === 0, 'Overlapping native mesh preparation owners.');
      const lists = [body.bodies, body.shells, body.faces, body.loops, body.coedges, body.edges, body.vertices];
      const records = lists.reduce((n, rows) => n + rows.length, 0);
      capacity(records <= RECORDS && ordinary.faces.length <= RECORDS && ordinary.edges.length <= RECORDS, 'Optional mesh source record capacity.');
      chargePreparation(records * 16 + ordinary.faces.length * 8 + ordinary.edges.length * 8);
      let refs = 0, poles = 0, maxPoles = 0;
      for (const rows of lists) for (const item of rows) capacity(item.id.length <= ID, 'Optional native source ID capacity.');
      for (const row of body.bodies) refs += row.shells.length;
      for (const row of body.shells) refs += row.faces.length;
      for (const row of body.faces) refs += row.loops.length;
      for (const row of body.loops) refs += row.coedges.length;
      capacity(refs <= REFERENCES, 'Optional native source reference capacity.'); chargePreparation(refs);
      const curve = (c: Brep['edges'][number]['curve']) => {
        const n = c.controlPoints.length;
        capacity(integer(c.degree) && c.degree >= 1 && c.degree <= 5 && n >= 2 && n <= 64 && c.knots.length <= 70 && c.weights.length === n, 'Optional native curve shape capacity.');
        poles += n; maxPoles = Math.max(maxPoles, n);
      };
      for (const edge of body.edges) curve(edge.curve);
      for (const coedge of body.coedges) if (coedge.pcurve) curve(coedge.pcurve);
      for (const face of body.faces) if (face.surface.kind === 'surface') {
        const rows = face.surface.controlPoints, n = rows.length, m = rows[0]?.length ?? 0;
        capacity(n >= 2 && n <= 16 && m >= 2 && m <= 16 && rows.every(row => row.length === m)
          && face.surface.knotsU.length <= 22 && face.surface.knotsV.length <= 22, 'Optional native surface shape capacity.');
        poles += n * m; maxPoles = Math.max(maxPoles, n * m);
      }
      capacity(poles <= REFERENCES, 'Optional native pole reference capacity.');
      const edgeLimits = new Map<string, number>(), faceLimits = new Map<string, { A: number; D: number; B: number; M: number }>();
      let P = 0, typedBytes = ordinary.positions.byteLength + ordinary.normals.byteLength + ordinary.indices.byteLength;
      for (const edge of ordinary.edges) {
        source(!edgeLimits.has(edge.edgeId), 'Duplicate actual ordinary edge ID.');
        const n = edge.points.length / 3; source(integer(n) && n >= 2, 'Invalid actual ordinary edge station shape.');
        edgeLimits.set(edge.edgeId, n); P += n; typedBytes += edge.points.byteLength;
      }
      const S = P - ordinary.edges.length;
      capacity(integer(S) && S <= SEGMENTS && typedBytes <= LIMIT, 'Optional native edge/typed mesh capacity.');
      const faceById = indexById(body.faces), loopById = indexById(body.loops), coById = indexById(body.coedges);
      source(faceById.size === body.faces.length && loopById.size === body.loops.length && coById.size === body.coedges.length, 'Duplicate actual native owner ID.');
      let A = 0, D = 0, maxA = 0, maxB = 0, maxM = 0;
      for (const f of ordinary.faces) {
        const face = faceById.get(f.faceId); source(face && !faceLimits.has(f.faceId), 'Actual ordinary face owner missing or repeated.');
        source(integer(f.vertexCount) && integer(f.indexCount / 3), 'Invalid actual ordinary face count.');
        let B = 0;
        for (const loopId of face.loops) { const loop = loopById.get(loopId); source(loop, 'Actual face loop missing.');
          for (const coId of loop.coedges) { const co = coById.get(coId); const n = co && edgeLimits.get(co.edge); source(n !== undefined, 'Actual face edge stations missing.'); B += n - 1; }
        }
        const a = f.vertexCount + 1, d = Math.max(f.indexCount / 3, 2 * a + 2 * face.loops.length), m = a * (a - 1) / 2;
        capacity(integer(a) && integer(d) && integer(m) && integer(B), 'Optional face count overflow.');
        faceLimits.set(f.faceId, { A: a, D: d, B, M: m }); A += a; D += d; maxA = Math.max(maxA, a); maxB = Math.max(maxB, B); maxM = Math.max(maxM, m);
      }
      source(faceLimits.size === body.faces.length && edgeLimits.size === body.edges.length, 'Actual ordinary mesh is not a full native-body inventory.');
      const G = (24 + 1) ** 2, Z = 256, R = records + refs;
      const numberSlots = 64 * A + 32 * D + 16 * P + 4 * maxM + 32 * G + 32 * maxPoles + 16 * R + 32 * Z;
      const referenceSlots = numberSlots, tableRecords = 8 * A + 8 * D + 8 * P + 2 * maxM + 8 * G + 8 * R + 2 * Z;
      const keyCodeUnits = 389 * (2 * S + 3 * D) + 194 * (maxA + 2 * maxB) + 800;
      const bytes = 8 * (numberSlots + referenceSlots + tableRecords) + 2 * keyCodeUnits;
      capacity(integer(bytes) && bytes <= LIMIT - retained, 'Optional guarded mesh logical allocation capacity.');
      capacity(Number.isFinite(quality), 'Optional native mesh quality unavailable.');
      const q = clamp(Math.floor(quality), 1, 64), U = Math.min(256, 16 * q + 1);
      // The retained edge/parameter/source-owner tables remain booked across bodies.
      const retainedBytes = 8 * (16 * P + 8 * records + 4 * refs) + 2 * 389 * S;
      capacity(integer(retainedBytes) && retainedBytes <= bytes, 'Optional retained native metadata capacity.');
      working = bytes; preparations++; let complete = false;
      const guard: NativeMeshPreparationGuard = { check(kind: NativeMeshPreparationKind, owner: string, nextCount: number): void {
        source(!complete && working === bytes && integer(nextCount), 'Invalid/stale optional mesher capacity call.');
        chargePreparation(1);
        let limit: number;
        const face = faceLimits.get(owner);
        switch (kind) {
          case 'source-records': limit = records; break;
          case 'edge-stations': { const edge = edgeLimits.get(owner); source(edge !== undefined, 'Foreign optional edge capacity owner.'); limit = edge; break; }
          case 'boundary': source(face, 'Foreign optional boundary capacity owner.'); limit = face.B; break;
          case 'face-points': source(face, 'Foreign optional point capacity owner.'); limit = face.A; break;
          case 'face-triangles': source(face, 'Foreign optional triangle capacity owner.'); limit = face.D; break;
          case 'adjacency': source(face, 'Foreign optional adjacency capacity owner.'); limit = face.M; break;
          case 'unfold-entries': source(face, 'Foreign optional unfold capacity owner.'); limit = 2 * face.M; break;
          case 'diagonals': limit = 3 * D; break;
          case 'segment-entries': limit = S; break;
          case 'seed-records': limit = G; break;
          case 'local-seeds': limit = G; break;
          case 'turning-axis': limit = U; break;
          case 'turning-pairs': limit = (U - 1) ** 2; break;
          case 'legalize-depth': limit = Z; break;
          case 'joined-vertices': limit = A; break;
          case 'joined-triangles': limit = D; break;
          default: throw new NativeProbeInvariantError('Unknown optional native mesh capacity kind.');
        }
        capacity(nextCount <= limit, 'Optional native mesh growth capacity.');
      } };
      return { guard, bookedLogicalBytes: bytes,
        finish(keepMetadata: boolean): void { source(!complete && working === bytes, 'Optional mesh capacity finished twice or lost its owner.'); complete = true; working = 0; if (keepMetadata) retained += retainedBytes; },
      };
    },
    close(): void { source(working === 0, 'Optional mesh account closed with a live preparation.'); retained = 0; },
  };
}

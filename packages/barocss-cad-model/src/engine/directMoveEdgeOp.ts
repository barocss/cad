// Registers the `direct-move-edge` feature kind on `@barocss/cad`'s PartOperationRegistry (#113)
// so `.bcad` history nodes execute the exact kernel `directMoveEdges` engine (supporting translate,
// slide, tilt, fillet, chamfer, tangent-chain, face-loop, and autoReblend) deterministically.
import {
  directMoveEdges,
  hasPartOperation,
  registerPartOperation,
  type DirectMoveEdgeSpec,
  type EdgeSelectionPropagation,
  type Point,
} from '@barocss/cad';

const KIND = 'direct-move-edge';
let registered = false;

function readPropagation(raw: unknown): EdgeSelectionPropagation | undefined {
  if (raw === undefined) return undefined;
  if (raw === 'none' || raw === 'tangent-chain' || raw === 'face-loop') return raw;
  throw new RangeError(`direct-move-edge: invalid propagation "${String(raw)}" (expected none | tangent-chain | face-loop)`);
}

export function registerDirectMoveEdgeOperation(): void {
  if (registered || hasPartOperation(KIND)) {
    registered = true;
    return;
  }
  registerPartOperation(
    KIND,
    (feature, ctx) => {
      const targets = ctx.targetBreps(feature.target, 'target');
      if (targets.length !== 1) {
        ctx.fail('SELECTION', 'direct-move-edge requires exactly one solid target body.');
      }
      const rawEdges = feature.edges;
      if (!Array.isArray(rawEdges) || rawEdges.length === 0 || rawEdges.some(e => typeof e !== 'string' || !e)) {
        ctx.fail('INPUT', 'direct-move-edge requires a non-empty edges array of persistent edge names.');
      }
      const edges = rawEdges as string[];
      const mode = feature.mode;
      const propagation = readPropagation(feature.propagation);
      const autoReblend = feature.autoReblend === true;
      const targetFace = typeof feature.targetFace === 'string' && feature.targetFace ? feature.targetFace : undefined;

      let spec: DirectMoveEdgeSpec;
      if (mode === 'translate') {
        const offset = ctx.xyz(feature.offset as [number, number, number], 'offset');
        spec = {
          edges,
          mode: 'translate',
          offset,
          ...(targetFace ? { targetFace } : {}),
          ...(propagation ? { propagation } : {}),
          ...(autoReblend ? { autoReblend: true } : {}),
        };
      } else if (mode === 'slide') {
        const distanceMM = ctx.dim(feature.distance as number, 'distance', false);
        const along = feature.along !== undefined ? ctx.xyz(feature.along as [number, number, number], 'along') : undefined;
        spec = {
          edges,
          mode: 'slide',
          distanceMM,
          ...(targetFace ? { targetFace } : {}),
          ...(along ? { along } : {}),
          ...(propagation ? { propagation } : {}),
          ...(autoReblend ? { autoReblend: true } : {}),
        };
      } else if (mode === 'tilt') {
        const angleDeg = ctx.dim(feature.angle as number, 'angle', false);
        const pivot = feature.pivot !== undefined ? ctx.xyz(feature.pivot as [number, number, number], 'pivot') : undefined;
        const axis = feature.axis !== undefined ? ctx.xyz(feature.axis as [number, number, number], 'axis') : undefined;
        spec = {
          edges,
          mode: 'tilt',
          angleDeg,
          ...(targetFace ? { targetFace } : {}),
          ...(pivot ? { pivot } : {}),
          ...(axis ? { axis } : {}),
          ...(propagation ? { propagation } : {}),
          ...(autoReblend ? { autoReblend: true } : {}),
        };
      } else if (mode === 'fillet') {
        const radiusMM = ctx.dim(feature.radius as number, 'radius', true);
        const rawShape = feature.shape as { kind?: unknown; tension?: unknown } | undefined;
        const shape = rawShape?.kind === 'g2'
          ? { kind: 'g2' as const, ...(typeof rawShape.tension === 'number' ? { tension: rawShape.tension } : {}) }
          : undefined;
        spec = {
          edges,
          mode: 'fillet',
          radiusMM,
          ...(propagation ? { propagation } : {}),
          ...(shape ? { shape } : {}),
        };
      } else if (mode === 'chamfer') {
        const distanceMM = ctx.dim(feature.distance as number, 'distance', true);
        const distance2MM = feature.distance2 !== undefined ? ctx.dim(feature.distance2 as number, 'distance2', true) : undefined;
        spec = {
          edges,
          mode: 'chamfer',
          distanceMM,
          ...(distance2MM !== undefined ? { distance2MM } : {}),
          ...(propagation ? { propagation } : {}),
        };
      } else {
        ctx.fail('INPUT', `direct-move-edge: unknown mode "${String(mode)}" (expected translate | slide | tilt | fillet | chamfer).`);
      }

      return () => {
        const result = directMoveEdges(targets[0], spec, ctx.at);
        return { kind: 'solid', brep: result.brep };
      };
    },
    { domain: 'direct-modeling', replace: true },
  );
  registered = true;
}

export type DirectMoveEdgePoint = Point;

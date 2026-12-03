// Part-model feature handler for `cell-grid` (#1337): raised knurls/grip pads and blind/through
// cut cell grids (diamond, hex, square, circle) up to 1,000 cells across planar, cylindrical, and
// smooth curved NURBS faces with strict B-rep validation and full boundary margin protection.
import { readFaceGeometry } from '../brep/analytic-surface.js';
import type { Brep } from '../brep/brep-core.js';
import { baseName } from '../brep/polyhedral-boolean.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { buildProfileLoop, type ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import {
  cellGridOperation,
  CellGridError,
  pointToFrame2D,
  resolvePlanarFaceFrame,
  type CellGridBoundaryRegion,
  type CellGridErrorCode,
  type CellGridInput,
  type CellGridMode,
  type CellGridShape,
} from '../features/cell-grid.js';
import type { Curve, Point } from '../types.js';
import { checkExpected, expectOf } from './part-expect.js';
import type { Tools } from './part-model.js';
import { brepOf } from './part-runtime.js';
import type { CadPartDim, CadPartErrorCode, CadPartFeature, CadPartPoint2, Frame, Result } from './part-types.js';

const KEYS = new Set([
  'id', 'kind', 'target', 'face', 'mode', 'cellShape',
  'pitch', 'cellSize', 'wallWidth', 'ribWidth', 'depth', 'through',
  'draft', 'margin', 'angle', 'sketch', 'boundary', 'center', 'width', 'height',
  'maxCells', 'expect', 'suppressed',
]);

function mapCellGridErrorCode(code: CellGridErrorCode): CadPartErrorCode {
  switch (code) {
    case 'CELL_GRID_INPUT': return 'INPUT';
    case 'CELL_GRID_FACES': return 'REFERENCE';
    case 'CELL_GRID_UNSUPPORTED_FACE': return 'CAPABILITY';
    case 'CELL_GRID_PARAMETER':
    case 'CELL_GRID_BOUNDS':
    case 'CELL_GRID_CELL_LIMIT':
      return 'PARAMETER';
    case 'CELL_GRID_GEOMETRY':
      return 'GEOMETRY';
  }
}

function mapSketchPointToWorld(frame: Frame | undefined, p: readonly [number, number]): Point {
  if (!frame) return [p[0], p[1], 0];
  const m = frame.m, o = frame.o;
  return [
    m[0] * p[0] + m[1] * p[1] + o[0],
    m[3] * p[0] + m[4] * p[1] + o[1],
    m[6] * p[0] + m[7] * p[1] + o[2],
  ];
}

function sampleProfileLoopToWorld(loop: readonly ProfileSegmentInput[], frame: Frame | undefined): Point[] {
  const built = buildProfileLoop(loop, { maximumSegments: 1024 });
  const pts: Point[] = [];
  for (const seg of built.segments) {
    if (seg.kind === 'line') {
      pts.push(mapSketchPointToWorld(frame, seg.start));
    } else if (seg.kind === 'arc') {
      if (!(seg.radius > 1e-8)) continue;
      const steps = Math.max(8, Math.ceil((Math.abs(seg.sweep) / (2 * Math.PI)) * 32));
      for (let k = 0; k < steps; k++) {
        const a = seg.startAngle + (seg.sweep * k) / steps;
        pts.push(mapSketchPointToWorld(frame, [seg.center[0] + seg.radius * Math.cos(a), seg.center[1] + seg.radius * Math.sin(a)]));
      }
    } else {
      const curve: Curve = {
        kind: 'curve',
        id: 'cg_sk_nurbs',
        degree: seg.degree,
        knots: seg.knots.slice(),
        controlPoints: seg.controlPoints.map(p => [p[0], p[1], 0]),
        weights: seg.weights.slice(),
      };
      const [t0, t1] = curveDomain(curve);
      const steps = 16;
      for (let k = 0; k < steps; k++) {
        const pt = evaluateCurve(curve, t0 + ((t1 - t0) * k) / steps);
        pts.push(mapSketchPointToWorld(frame, [pt[0], pt[1]]));
      }
    }
  }
  return pts;
}

export function cellGridPartOperation(
  f: CadPartFeature & Record<string, unknown>,
  t: Tools,
): () => Result {
  const { dim, xy, solids, ref, fail, at } = t;

  for (const key of Object.keys(f)) {
    if (!KEYS.has(key)) fail('INPUT', `[CELL_GRID_INPUT] cell-grid has no field ${key}`);
  }

  const target = solids(f.target as string, 'target');
  if (target.length !== 1) {
    fail('REFERENCE', '[CELL_GRID_INPUT] cell-grid target must resolve to one nonempty solid body');
  }

  const faceName = f.face;
  if (typeof faceName !== 'string' || !faceName.trim()) {
    fail('INPUT', '[CELL_GRID_INPUT] cell-grid requires a target face name');
  }

  const mode = f.mode as unknown;
  if (mode !== 'raised' && mode !== 'cut') {
    fail('INPUT', '[CELL_GRID_INPUT] cell-grid mode must be "raised" or "cut"');
  }

  const cellShape = f.cellShape as unknown;
  if (cellShape !== 'diamond' && cellShape !== 'hex' && cellShape !== 'square' && cellShape !== 'circle') {
    fail('INPUT', '[CELL_GRID_INPUT] cell-grid cellShape must be "diamond", "hex", "square", or "circle"');
  }

  const through = f.through === undefined ? false : f.through;
  if (typeof through !== 'boolean') {
    fail('INPUT', '[CELL_GRID_INPUT] cell-grid through must be a boolean');
  }

  const pitch = f.pitch !== undefined ? dim(f.pitch as CadPartDim, 'pitch', true) : undefined;
  const cellSize = f.cellSize !== undefined ? dim(f.cellSize as CadPartDim, 'cellSize', true) : undefined;
  const wallWidth = f.wallWidth !== undefined ? dim(f.wallWidth as CadPartDim, 'wallWidth', true) : undefined;
  const ribWidth = f.ribWidth !== undefined ? dim(f.ribWidth as CadPartDim, 'ribWidth', true) : undefined;
  const depth = f.depth !== undefined ? dim(f.depth as CadPartDim, 'depth', true) : undefined;
  const margin = f.margin !== undefined ? dim(f.margin as CadPartDim, 'margin') : undefined;
  const draft = f.draft !== undefined ? Number(f.draft) : undefined;
  const angle = f.angle !== undefined ? Number(f.angle) : undefined;
  const maxCells = f.maxCells !== undefined ? Number(f.maxCells) : undefined;

  if (draft !== undefined && !Number.isFinite(draft)) {
    fail('PARAMETER', '[CELL_GRID_PARAMETER] cell-grid draft must be a finite number (degrees)');
  }
  if (angle !== undefined && !Number.isFinite(angle)) {
    fail('PARAMETER', '[CELL_GRID_PARAMETER] cell-grid angle must be a finite number (degrees)');
  }
  if (maxCells !== undefined && (!Number.isInteger(maxCells) || maxCells < 1)) {
    fail('PARAMETER', '[CELL_GRID_PARAMETER] cell-grid maxCells must be a positive integer');
  }

  const hasBoundary =
    f.sketch !== undefined ||
    f.boundary !== undefined ||
    f.center !== undefined ||
    f.width !== undefined ||
    f.height !== undefined;

  const boundaryKind = f.boundary as unknown;
  if (boundaryKind !== undefined && boundaryKind !== 'rectangle' && boundaryKind !== 'circle') {
    fail('INPUT', '[CELL_GRID_INPUT] cell-grid boundary must be "rectangle" or "circle"');
  }

  const center2 = f.center !== undefined ? xy(f.center as CadPartPoint2, 'center') : undefined;
  const width = f.width !== undefined ? dim(f.width as CadPartDim, 'width', true) : undefined;
  const height = f.height !== undefined ? dim(f.height as CadPartDim, 'height', true) : undefined;

  let sketchRef: Extract<Result, { kind: 'sketch' }> | null = null;
  if (f.sketch !== undefined) {
    if (typeof f.sketch !== 'string' || !f.sketch.trim()) {
      return fail('INPUT', '[CELL_GRID_INPUT] cell-grid sketch must be a sketch feature name');
    }
    const looked = ref(f.sketch, 'cell-grid sketch').result;
    if (looked.kind !== 'sketch') {
      return fail('REFERENCE', `[CELL_GRID_INPUT] "${f.sketch}" must reference a sketch feature`);
    }
    sketchRef = looked;
  }

  const expect = expectOf(f, fail);

  return () => {
    let currentBrep: Brep = brepOf(target[0], at);
    if (expect) checkExpected(currentBrep, expect, false, 'cell-grid', fail);

    const exactMatch = currentBrep.faces.find(face => face.name === faceName || face.id === faceName);
    const matchedFaces = exactMatch
      ? [exactMatch]
      : currentBrep.faces.filter(face => face.name && (baseName(face.name) === faceName || face.name.startsWith(`${faceName}#`)));

    if (matchedFaces.length === 0) {
      return fail('REFERENCE', `[CELL_GRID_FACES] face "${faceName}" not found on target body`);
    }

    const firstFace = matchedFaces[0];
    const matchedRefs = matchedFaces.map(face => ({
      name: face.name,
      shellIndex: currentBrep.faces.indexOf(face),
    }));
    let boundary: CellGridBoundaryRegion | undefined;
    if (hasBoundary) {
      let sketchRings: [number, number][][] | undefined;
      if (sketchRef) {
        const geom = readFaceGeometry(firstFace);
        if (geom.kind !== 'plane') {
          return fail(
            'CAPABILITY',
            '[CELL_GRID_UNSUPPORTED_FACE] sketch boundaries are supported on planar target faces; use margin or width/height on cylindrical/curved faces',
          );
        }
        const faceFrame = resolvePlanarFaceFrame(firstFace, geom);
        const loops = [sketchRef.outer, ...(sketchRef.holes ?? [])];
        sketchRings = loops.map(loop => {
          const worldPts = sampleProfileLoopToWorld(loop, sketchRef.frame);
          return worldPts.map(wp => {
            const d = (wp[0] - faceFrame.origin[0]) * faceFrame.n[0]
              + (wp[1] - faceFrame.origin[1]) * faceFrame.n[1]
              + (wp[2] - faceFrame.origin[2]) * faceFrame.n[2];
            if (Math.abs(d) > 0.05) {
              fail('GEOMETRY', '[CELL_GRID_BOUNDS] boundary sketch must lie on the target planar face');
            }
            const [px, py] = pointToFrame2D(faceFrame, wp);
            return [px, py];
          });
        });
      }

      boundary = {
        ...(sketchRings ? { sketchRings } : {}),
        ...(boundaryKind !== undefined ? { kind: boundaryKind as 'rectangle' | 'circle' } : {}),
        ...(center2 ? { center: center2 } : {}),
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
      };
    }

    const input: CellGridInput = {
      mode: mode as CellGridMode,
      cellShape: cellShape as CellGridShape,
      ...(pitch !== undefined ? { pitch } : {}),
      ...(cellSize !== undefined ? { cellSize } : {}),
      ...(wallWidth !== undefined ? { wallWidth } : {}),
      ...(ribWidth !== undefined ? { ribWidth } : {}),
      ...(depth !== undefined ? { depth } : {}),
      ...(through ? { through: true } : {}),
      ...(draft !== undefined ? { draft } : {}),
      ...(margin !== undefined ? { margin } : {}),
      ...(angle !== undefined ? { angle } : {}),
      ...(boundary ? { boundary } : {}),
      ...(maxCells !== undefined ? { maxCells } : {}),
    };

    try {
      let applied = 0;
      let lastBoundsErr: CellGridError | null = null;
      let totalCells = 0;
      const limitBudget = input.maxCells ?? 1000;

      for (const targetRef of matchedRefs) {
        const remainingBudget = matchedRefs.length > 1 ? Math.max(1, limitBudget - totalCells) : limitBudget;
        const nextTargetFace = (targetRef.name ? currentBrep.faces.find(f => f.name === targetRef.name) : undefined)
          ?? currentBrep.faces.find((_, idx) => idx === targetRef.shellIndex);
        if (!nextTargetFace) continue;
        try {
          const out = cellGridOperation(currentBrep, nextTargetFace, matchedRefs.length > 1 ? { ...input, maxCells: remainingBudget } : input);
          currentBrep = out.brep;
          totalCells += out.report.cellCount;
          applied++;
        } catch (err) {
          if (err instanceof CellGridError && err.code === 'CELL_GRID_BOUNDS' && matchedRefs.length > 1) {
            lastBoundsErr = err;
            continue;
          }
          throw err;
        }
      }

      if (applied === 0 && lastBoundsErr) {
        throw lastBoundsErr;
      }

      return {
        kind: 'solid',
        parts: [{ solid: { kind: 'brep', brep: currentBrep } }],
      };
    } catch (cause) {
      if (cause instanceof CellGridError) {
        return fail(mapCellGridErrorCode(cause.code), cause.message);
      }
      throw cause;
    }
  };
}

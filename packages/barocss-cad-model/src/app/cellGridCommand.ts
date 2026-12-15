// Interactive Studio command for the raised/cut Cell Grid tool (#1337):
// Diamond/hex/square/circle knurls, grip pads, and dense perforation grids across planar & curved faces.
import { withNode } from '../doc/graph';
import type { CellGridNode } from '../doc/nodeTypes';
import type { DisplayFace } from '../engine/mesh';
import { refusal } from '../engine/refusal';
import { refOf } from './bodyRef';
import type { Command, Ctx, Field, HandleSpec, Values } from './commands';
import { pickedSketches } from './profiles';

interface SelectedCellGridFace {
  readonly body: Ctx['bodies'][number];
  readonly face: DisplayFace;
  readonly faceName: string;
}

const ok = { ok: true } as const;
const no = (reason: string) => ({ ok: false as const, reason });

function selectedCellGridFace(ctx: Ctx): SelectedCellGridFace | null {
  if (ctx.selection.faces.length !== 1 || ctx.selection.edges.length > 0 || ctx.direct?.length) return null;
  const sel = ctx.selection.faces[0];
  const body = ctx.bodies[sel.body];
  const face = body?.mesh.faces[sel.face];
  if (!body || !face || !face.name) return null;
  const faceName = face.name.split('+')[0];
  if (!faceName) return null;
  return { body, face, faceName };
}

/** Only bind a sketch outline when the user explicitly selected one sketch (never hijack unrelated document sketches). */
function explicitSelectedSketch(ctx: Ctx): number | null {
  const picked = ctx.selection.sketches;
  if (!picked || picked.length !== 1) return null;
  const resolved = pickedSketches(ctx.doc.nodes, picked);
  return resolved.length === 1 ? resolved[0] : null;
}

const CELL_GRID_MODE_OPTIONS = [
  { value: 'raised', label: 'Raised (knurl / grip)' },
  { value: 'cut', label: 'Cut (pocket / through)' },
] as const;
const CELL_GRID_SHAPE_OPTIONS = [
  { value: 'diamond', label: 'Diamond' },
  { value: 'hex', label: 'Hexagon' },
  { value: 'square', label: 'Square' },
  { value: 'circle', label: 'Circle' },
] as const;
const CELL_GRID_THROUGH_OPTIONS = [
  { value: 'no', label: 'No (blind pocket)' },
  { value: 'yes', label: 'Yes (through wall)' },
] as const;
const CELL_GRID_CLIP_OPTIONS = [
  { value: 'whole', label: 'Whole cells only' },
  { value: 'free', label: 'Trim at boundary (free)' },
] as const;
const CELL_GRID_DEFAULTS_BASE = {
  mode: 'raised',
  cellShape: 'diamond',
  cellSize: 3.5,
  wallWidth: 1.5,
  depth: 1.2,
  through: 'no',
  draft: 0,
  margin: 2,
  angle: 0,
  clip: 'whole',
  width: 30,
  height: 30,
} as const;
const CELL_GRID_DEFAULTS_FACE: Values = { ...CELL_GRID_DEFAULTS_BASE, boundary: 'face' };
const CELL_GRID_DEFAULTS_SKETCH: Values = { ...CELL_GRID_DEFAULTS_BASE, boundary: 'sketch' };

export const cellGridCommand: Command = {
  id: 'cell-grid',
  label: 'Cell Grid',
  icon: 'cad-cell-grid',
  group: 'modify',
  keywords: 'cell grid knurl grip pad diamond hex square circle perforation embossed cut array',
  hint: 'Create a raised knurl / grip pad or blind / through cut cell grid (diamond, hex, square, circle) on a planar, cylindrical, or curved face',
  available: ctx => selectedCellGridFace(ctx)
    ? ok
    : no('Select one planar, cylindrical, or smooth curved face on a solid body for Cell Grid.'),
  defaults: (ctx): Values => {
    const picked = selectedCellGridFace(ctx);
    const hasSketch = explicitSelectedSketch(ctx) !== null && picked?.face.kind === 'plane';
    return hasSketch ? CELL_GRID_DEFAULTS_SKETCH : CELL_GRID_DEFAULTS_FACE;
  },
  handles: (ctx, values): HandleSpec[] => {
    const picked = selectedCellGridFace(ctx);
    if (!picked) return [];
    const face = picked.face;
    const rawN = face.exact?.kind === 'plane' ? face.exact.n : face.normal;
    const nLen = Math.hypot(rawN[0], rawN[1], rawN[2]);
    if (nLen < 1e-6) return [];
    const n: [number, number, number] = [rawN[0] / nLen, rawN[1] / nLen, rawN[2] / nLen];
    const seed: [number, number, number] = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
    const dotSN = seed[0] * n[0] + seed[1] * n[1] + seed[2] * n[2];
    const ux = seed[0] - dotSN * n[0], uy = seed[1] - dotSN * n[1], uz = seed[2] - dotSN * n[2];
    const uLen = Math.hypot(ux, uy, uz) || 1;
    const u: [number, number, number] = [ux / uLen, uy / uLen, uz / uLen];
    const v: [number, number, number] = [
      n[1] * u[2] - n[2] * u[1],
      n[2] * u[0] - n[0] * u[2],
      n[0] * u[1] - n[1] * u[0],
    ];
    const c = face.centroid;
    const out: HandleSpec[] = [];
    const mode = String(values.mode ?? 'raised');
    const through = String(values.through ?? 'no') === 'yes';
    const depth = Number(values.depth ?? 1.2);
    if ((mode === 'raised' || !through) && Number.isFinite(depth)) {
      const sign = mode === 'cut' ? -1 : 1;
      const dir: [number, number, number] = [n[0] * sign, n[1] * sign, n[2] * sign];
      out.push({
        key: 'depth',
        at: [c[0] + dir[0] * depth, c[1] + dir[1] * depth, c[2] + dir[2] * depth],
        dir,
        min: 0.1,
        step: 0.2,
        flipOnZero: { key: 'mode', normal: 'raised', flipped: 'cut', minAbs: 0.1 },
      });
    }
    const cellSize = Number(values.cellSize ?? 3.5);
    if (Number.isFinite(cellSize)) {
      out.push({
        key: 'cellSize',
        at: [c[0] + u[0] * (cellSize / 2), c[1] + u[1] * (cellSize / 2), c[2] + u[2] * (cellSize / 2)],
        dir: u,
        scale: 2,
        min: 0.2,
        step: 0.5,
      });
    }
    const boundary = String(values.boundary ?? 'face');
    const width = Number(values.width ?? 30);
    const height = Number(values.height ?? 30);
    if ((boundary === 'rectangle' || boundary === 'circle') && Number.isFinite(width)) {
      out.push({
        key: 'width',
        at: [c[0] + u[0] * (width / 2), c[1] + u[1] * (width / 2), c[2] + u[2] * (width / 2)],
        dir: u,
        scale: 2,
        min: 1,
        step: 1,
      });
    }
    if (boundary === 'rectangle' && Number.isFinite(height)) {
      out.push({
        key: 'height',
        at: [c[0] + v[0] * (height / 2), c[1] + v[1] * (height / 2), c[2] + v[2] * (height / 2)],
        dir: v,
        scale: 2,
        min: 1,
        step: 1,
      });
    }
    return out;
  },
  fields: (ctx, values): Field[] => {
    const picked = selectedCellGridFace(ctx);
    const sketchIdx = explicitSelectedSketch(ctx);
    const isPlanar = picked?.face.kind === 'plane';
    const hasSketch = sketchIdx !== null && isPlanar;
    const mode = String(values?.mode ?? 'raised');
    const through = String(values?.through ?? 'no') === 'yes';
    const boundary = String(values?.boundary ?? (hasSketch ? 'sketch' : 'face'));

    return [
      {
        key: 'mode',
        label: 'Mode',
        kind: 'choice',
        options: CELL_GRID_MODE_OPTIONS,
      },
      {
        key: 'cellShape',
        label: 'Cell shape',
        kind: 'choice',
        options: CELL_GRID_SHAPE_OPTIONS,
      },
      { key: 'cellSize', label: 'Cell size', kind: 'mm', min: 0.2, step: 0.5 },
      { key: 'wallWidth', label: 'Wall / rib width', kind: 'mm', min: 0.1, step: 0.25 },
      {
        key: 'through',
        label: 'Cut through',
        kind: 'choice',
        options: CELL_GRID_THROUGH_OPTIONS,
        when: () => mode === 'cut',
      },
      {
        key: 'depth',
        label: mode === 'cut' ? 'Cut depth' : 'Bump height',
        kind: 'mm',
        min: 0.1,
        step: 0.2,
        when: () => mode === 'raised' || !through,
      },
      { key: 'draft', label: 'Draft angle', kind: 'deg', min: 0, max: 40, step: 1 },
      { key: 'margin', label: 'Boundary margin', kind: 'mm', min: 0, step: 0.5 },
      { key: 'angle', label: 'Pattern angle', kind: 'deg', min: -180, max: 180, step: 15 },
      {
        key: 'clip',
        label: 'Boundary clip',
        kind: 'choice',
        options: CELL_GRID_CLIP_OPTIONS,
      },
      {
        key: 'boundary',
        label: 'Region',
        kind: 'choice',
        options: [
          ...(hasSketch ? [{ value: 'sketch', label: `Sketch ${sketchIdx! + 1} (selected)` }] : []),
          { value: 'face', label: 'Whole face (inset by margin)' },
          { value: 'rectangle', label: 'Rectangle' },
          { value: 'circle', label: 'Circle' },
        ],
      },
      {
        key: 'width',
        label: boundary === 'circle' ? 'Region diameter' : 'Region width',
        kind: 'mm',
        min: 1,
        step: 1,
        when: () => boundary === 'rectangle' || boundary === 'circle',
      },
      {
        key: 'height',
        label: 'Region height',
        kind: 'mm',
        min: 1,
        step: 1,
        when: () => boundary === 'rectangle',
      },
    ];
  },
  steps: (ctx, values) => {
    const picked = selectedCellGridFace(ctx);
    const sketchIdx = explicitSelectedSketch(ctx);
    const boundaryChoice = String(values?.boundary ?? (sketchIdx !== null && picked?.face.kind === 'plane' ? 'sketch' : 'face'));
    return [
      ...(picked ? [{ label: 'Face', text: picked.faceName, done: true }] : []),
      ...(sketchIdx !== null && picked?.face.kind === 'plane' && boundaryChoice === 'sketch'
        ? [{ label: 'Outline', text: `Sketch ${sketchIdx + 1}`, done: true }]
        : []),
    ];
  },
  build: (ctx, values) => {
    const picked = selectedCellGridFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', 'Select one target face for Cell Grid.');

    const mode = values.mode === 'cut' ? 'cut' : 'raised';
    const rawShape = String(values.cellShape ?? 'diamond');
    const cellShape: CellGridNode['cellShape'] =
      rawShape === 'hex' || rawShape === 'square' || rawShape === 'circle' ? rawShape : 'diamond';
    const cellSize = Number(values.cellSize ?? 3.5);
    const wallWidth = Number(values.wallWidth ?? 1.5);
    const through = mode === 'cut' && String(values.through ?? 'no') === 'yes';
    const depth = Number(values.depth ?? 1.2);
    const draft = Number(values.draft ?? 0);
    const margin = Number(values.margin ?? 2);
    const angle = Number(values.angle ?? 0);
    const clip: CellGridNode['clip'] = values.clip === 'free' ? 'free' : undefined;

    const sketchIdx = explicitSelectedSketch(ctx);
    const boundaryChoice = String(values.boundary ?? (sketchIdx !== null && picked.face.kind === 'plane' ? 'sketch' : 'face'));
    const useSketch = sketchIdx !== null && picked.face.kind === 'plane' && boundaryChoice === 'sketch';

    const node: CellGridNode = {
      kind: 'cell-grid',
      parent: refOf(picked.body),
      face: picked.faceName,
      mode,
      cellShape,
      cellSize,
      wallWidth,
      ...(!through ? { depth } : {}),
      ...(through ? { through: true } : {}),
      ...(draft !== 0 ? { draft } : {}),
      ...(margin !== 0 ? { margin } : {}),
      ...(angle !== 0 ? { angle } : {}),
      ...(clip ? { clip } : {}),
      ...(useSketch ? { sketch: sketchIdx } : {}),
      ...(!useSketch && (boundaryChoice === 'rectangle' || boundaryChoice === 'circle')
        ? {
            boundary: boundaryChoice,
            width: Number(values.width ?? 30),
            ...(boundaryChoice === 'rectangle' ? { height: Number(values.height ?? 30) } : {}),
          }
        : {}),
    };

    return withNode(ctx.doc, node);
  },
};

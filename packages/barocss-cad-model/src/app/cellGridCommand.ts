// Interactive Studio command for the raised/cut Cell Grid tool (#1337):
// Diamond/hex/square/circle knurls, grip pads, and dense perforation grids across planar & curved faces.
import { withNode } from '../doc/graph';
import type { CellGridNode } from '../doc/nodeTypes';
import type { DisplayFace } from '../engine/mesh';
import { refusal } from '../engine/refusal';
import { refOf } from './bodyRef';
import type { Command, Ctx, Field, Values } from './commands';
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
    return {
      mode: 'raised',
      cellShape: 'diamond',
      cellSize: 3.5,
      wallWidth: 1.5,
      depth: 1.2,
      through: 'no',
      draft: 0,
      margin: 2,
      angle: 0,
      boundary: hasSketch ? 'sketch' : 'face',
      width: 30,
      height: 30,
    };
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
        options: [
          { value: 'raised', label: 'Raised (knurl / grip)' },
          { value: 'cut', label: 'Cut (pocket / through)' },
        ],
      },
      {
        key: 'cellShape',
        label: 'Cell shape',
        kind: 'choice',
        options: [
          { value: 'diamond', label: 'Diamond' },
          { value: 'hex', label: 'Hexagon' },
          { value: 'square', label: 'Square' },
          { value: 'circle', label: 'Circle' },
        ],
      },
      { key: 'cellSize', label: 'Cell size', kind: 'mm', min: 0.2, step: 0.5 },
      { key: 'wallWidth', label: 'Wall / rib width', kind: 'mm', min: 0.1, step: 0.25 },
      {
        key: 'through',
        label: 'Cut through',
        kind: 'choice',
        options: [{ value: 'no', label: 'No (blind pocket)' }, { value: 'yes', label: 'Yes (through wall)' }],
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

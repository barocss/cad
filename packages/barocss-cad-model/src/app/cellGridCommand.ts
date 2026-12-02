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
  defaults: (): Values => ({
    mode: 'raised',
    cellShape: 'diamond',
    cellSize: 3.5,
    wallWidth: 1.5,
    depth: 1.2,
    through: 'no',
    draft: 0,
    margin: 2,
    angle: 0,
    boundary: 'face',
    width: 30,
    height: 30,
  }),
  fields: (ctx, values): Field[] => {
    const picked = selectedCellGridFace(ctx);
    const hasSketch = pickedSketches(ctx.doc.nodes, ctx.selection.sketches).length === 1;
    const isPlanar = picked?.face.kind === 'plane';
    const mode = String(values?.mode ?? 'raised');
    const through = String(values?.through ?? 'no') === 'yes';
    const boundary = String(values?.boundary ?? 'face');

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
          { value: 'face', label: 'Whole face (inset by margin)' },
          { value: 'rectangle', label: 'Rectangle' },
          { value: 'circle', label: 'Circle' },
        ],
        when: () => !hasSketch || !isPlanar,
      },
      {
        key: 'width',
        label: boundary === 'circle' ? 'Region diameter' : 'Region width',
        kind: 'mm',
        min: 1,
        step: 1,
        when: () => (!hasSketch || !isPlanar) && boundary !== 'face',
      },
      {
        key: 'height',
        label: 'Region height',
        kind: 'mm',
        min: 1,
        step: 1,
        when: () => (!hasSketch || !isPlanar) && boundary === 'rectangle',
      },
    ];
  },
  steps: ctx => {
    const picked = selectedCellGridFace(ctx);
    const sketches = pickedSketches(ctx.doc.nodes, ctx.selection.sketches);
    return [
      ...(picked ? [{ label: 'Face', text: picked.faceName, done: true }] : []),
      ...(sketches.length === 1 && picked?.face.kind === 'plane'
        ? [{ label: 'Outline', text: `Sketch ${sketches[0] + 1}`, done: true }]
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

    const sketches = pickedSketches(ctx.doc.nodes, ctx.selection.sketches);
    const useSketch = sketches.length === 1 && picked.face.kind === 'plane';
    const boundaryChoice = String(values.boundary ?? 'face');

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
      ...(useSketch ? { sketch: sketches[0] } : {}),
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

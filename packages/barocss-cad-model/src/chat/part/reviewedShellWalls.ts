import { boxShellSelection } from '../../app/boxShellSelection';
import { perFaceShellSelection } from '../../app/perFaceShellSelection';
import type { Ctx } from '../../app/commands';
import type { NameSelection } from '../names';

const noPicks = (value: unknown) => value === undefined || (Array.isArray(value) && value.length === 0);

function isOriginalCardinalRectBody(ctx: Ctx, body: Ctx['bodies'][number] | undefined): boolean {
  if (!body?.ref || body.ref.side !== 'solid' || body.mesh.faces.length !== 6) return false;
  const source = ctx.doc.nodes[body.ref.node];
  if (source?.kind !== 'extrude' || source.draft) return false;
  const sketch = ctx.doc.nodes[source.sketch];
  return sketch?.kind === 'sketch' && sketch.profile === 'rectangle'
    && !sketch.holes?.length && !sketch.regions?.length
    && body.mesh.faces.every(face => !!face.nativePlaneName && !!face.nativeAlignFace);
}

/** Require explicit current topology and every kept thickness before the command can use its Studio defaults. */
export function reviewedShellWallsProblem(ctx: Ctx, names: NameSelection, args: Record<string, unknown>, values: Record<string, unknown>): string | undefined {
  if (args.expectedRevision === undefined)
    return 'Per-face Shell needs expectedRevision from query.rebuild for the same part.';
  const { bodies, faces, edges } = ctx.selection;
  const closed = bodies.length > 0 || names.faces.length === 0;
  const box = boxShellSelection(ctx, 'shell');
  if (box) {
    if (closed) {
      const body = ctx.bodies[bodies[0]];
      if (!Array.isArray(args.bodies) || args.bodies.length !== 1 || bodies.length !== 1
        || !body || args.bodies[0] !== body.key || !noPicks(args.faces) || !noPicks(args.edges)
        || faces.length || edges.length || args.point !== undefined)
        return 'Closed per-face Shell needs one exact original rectangular body ID, with no opening picks.';
    } else {
      const selected = faces.map(pick => ctx.bodies[pick.body]?.mesh.faces[pick.face]?.nativePlaneName);
      if (!Array.isArray(args.faces) || names.faces.length > 4 || args.faces.length !== names.faces.length
        || faces.length !== names.faces.length || edges.length || args.point !== undefined ||
        names.faces.some(name => !selected.includes(name)
          || ctx.bodies.flatMap(body => body.mesh.faces.filter(face => face.nativePlaneName === name)).length !== 1))
        return 'Per-face Shell needs exact original native face names for its openings.';
    }
    const invalid = box.walls.filter(({ key }) => !Object.hasOwn(values, key) || !Number.isFinite(values[key]));
    if (invalid.length) return `Give a finite thickness in mm for each kept wall: ${invalid.map(({ key }) => key).join(', ')}.`;
    return undefined;
  }

  const perFace = perFaceShellSelection(ctx);
  if (!perFace) {
    const looksLikeCardinalBox = (bodies.length > 0 && isOriginalCardinalRectBody(ctx, ctx.bodies[bodies[0]]))
      || (!bodies.length && !faces.length && ctx.bodies.length === 1 && isOriginalCardinalRectBody(ctx, ctx.bodies[0]))
      || (faces.length > 0 && isOriginalCardinalRectBody(ctx, ctx.bodies[faces[0]!.body]));
    if (looksLikeCardinalBox) {
      return closed ? 'Closed per-face Shell needs one exact original rectangular body ID.'
        : 'Use one to four distinct original faces on the same box.';
    }
    return closed ? 'Closed per-face Shell needs one valid solid body ID.'
      : 'Use distinct logical face names on the same valid solid body (leaving at least one kept wall).';
  }
  if (closed) {
    const body = ctx.bodies[bodies[0]];
    if (!Array.isArray(args.bodies) || args.bodies.length !== 1 || bodies.length !== 1
      || !body || args.bodies[0] !== body.key || !noPicks(args.faces) || !noPicks(args.edges)
      || faces.length || edges.length || args.point !== undefined) {
      return 'Closed per-face Shell needs one exact solid body ID, with no opening picks.';
    }
  } else if (!Array.isArray(args.faces) || args.faces.length !== names.faces.length
    || faces.length !== names.faces.length || edges.length || args.point !== undefined
    || perFace.open.length !== names.faces.length) {
    return 'Per-face Shell needs exact distinct logical face names on one solid body.';
  }
  const invalid = perFace.walls.filter(({ key }) => !Object.hasOwn(values, key) || !Number.isFinite(values[key]));
  if (invalid.length) return `Give a finite thickness in mm for each kept wall: ${invalid.map(({ key }) => key).join(', ')}.`;
}

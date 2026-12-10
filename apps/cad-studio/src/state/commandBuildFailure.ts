import { isStraightHexagonalExtrusion } from '@barocss/cad-model/engine/doc';
import type { Ctx } from '@barocss/cad-model/app/commands';
import { bodyKeyFor } from '@barocss/cad-model/engine/ids';
import { friendlyCause, type FriendlyError } from '@barocss/cad-model/engine/errors';
import { isRefusal } from '@barocss/cad-model/engine/refusal';
import { closedFilletPerimeter } from './closedFilletPerimeter';
import { DRAFT_EDIT } from '@barocss/cad-model/app/draftEdit';
import { PIVOT_FACE } from '@barocss/cad-model/app/pivotFaceCommand';

/** Explicit, named rows that the existing Edit picked edges list can remove. */
function removablePickedEdgeCount(ctx: Ctx): number | null {
  const picked = ctx.selection.edges;
  if (picked.length < 2 || ctx.selection.faces.length || ctx.direct?.length) return null;
  const bodyIndex = picked[0].body, body = ctx.bodies[bodyIndex], ref = body?.ref;
  const node = ref && ctx.doc.nodes[ref.node];
  if (!Number.isInteger(bodyIndex) || !body || !ref || !node || node.suppressed || node.held
    || bodyKeyFor(ctx.doc.nodes, ref.node, ref.side) !== body.key
    || picked.some(p => p.body !== bodyIndex || !Number.isInteger(p.edge) || !body.mesh.edges[p.edge])
    || new Set(picked.map(p => p.edge)).size !== picked.length) return null;
  for (const pick of picked) {
    const edge = body.mesh.edges[pick.edge];
    if (!edge.names.length || new Set(edge.names).size !== edge.names.length
      || edge.names.some(name => !name || body.mesh.edges.filter(e => e.names.includes(name)).length !== 1)) return null;
  }
  return picked.length;
}

/** Explain only owned build refusals whose command and selection prove the recovery. */
export function commandBuildFailure(command: string, cause: unknown, ctx?: Ctx): FriendlyError {
  if (command === 'shell' && isRefusal(cause, 'SHELL_DISCONNECTED')) return friendlyCause(cause);
  if (command === 'fillet' && ctx && isRefusal(cause, 'FILLET_CHAIN')
    && cause.message === '[FILLET_CHAIN] An interior radius needs one original straight edge.') {
    const count = removablePickedEdgeCount(ctx);
    if (count !== null) return { title: 'An interior radius needs one original straight edge',
      hint: `${count} edges are picked. Open Edit picked edges and remove the extra edges, keeping one original straight edge.`,
      detail: cause.message, code: cause.code };
  }
  if (command === 'fillet' && ctx && isRefusal(cause, 'FILLET_CHAIN')
    && cause.message === '[FILLET_CHAIN] A varying radius needs the picked edges to form one open chain: its two ends take the two radii.') {
    const perimeter = closedFilletPerimeter(ctx);
    if (perimeter) return { title: 'The picked edges form a closed perimeter',
      hint: 'Switch to Edges and select an open chain, such as the arc without its closing edges.' + (perimeter.individuallyPicked
        ? ' Or open Edit picked edges and remove edges to open the perimeter.' : ''),
      detail: cause.message, code: cause.code };
  }
  if ((command === 'draft' || command === DRAFT_EDIT || command === PIVOT_FACE) && isRefusal(cause, 'DRAFT_ANGLE')) return friendlyCause(cause);
  if (command === 'place-on-face' && isRefusal(cause)) return friendlyCause(cause);
  if (command === 'offset-face' && ctx && isRefusal(cause, 'VALUE')
    && cause.message === '[VALUE] Offset face: the other cap is not a congruent native right-prism cap.'
    && ctx.selection.faces.length === 1) {
    const picked = ctx.selection.faces[0], body = ctx.bodies[picked.body], ref = body?.ref;
    const node = ref && ctx.doc.nodes[ref.node];
    if (ref?.side === 'solid' && node?.kind === 'extrude' && node.draft
      && bodyKeyFor(ctx.doc.nodes, ref.node, ref.side) === body.key) {
      return { title: 'Offset face does not support this tapered cap',
        hint: 'Changing Offset distance will not enable this face. Cancel Offset face, then open the original Extrude in History and edit Distance to change its height.',
        detail: cause.message, code: cause.code };
    }
  }
  if (command === 'offset-face' && ctx && isRefusal(cause, 'VALUE')
    && cause.message === '[VALUE] Offset face: the current native topology is outside the unpartitioned cap profile.'
    && ctx.selection.faces.length === 1) {
    const picked = ctx.selection.faces[0], body = ctx.bodies[picked.body], ref = body?.ref;
    const node = ref && ctx.doc.nodes[ref.node], face = body?.mesh.faces[picked.face];
    const sketch = node?.kind === 'extrude' ? ctx.doc.nodes[node.sketch] : undefined;
    if (ref?.side === 'solid' && node?.kind === 'extrude' && isStraightHexagonalExtrusion(ctx.doc.nodes, node)
      && sketch?.kind === 'sketch' && !sketch.plane && face?.nativeAxisPlane && face.nativeAxisPlane.axis !== 'z'
      && bodyKeyFor(ctx.doc.nodes, ref.node, ref.side) === body.key) {
      return { title: 'Offset face does not support this prism side',
        hint: 'Changing Offset distance will not enable this face. Cancel Offset face and select a wall on a straight convex hexagonal prism.',
        detail: cause.message, code: cause.code };
    }
  }
  if (command === 'distribute' && isRefusal(cause, 'NO_ROOM', 'NO_CHANGE', 'ALIGN_PICK', 'PART_MATED', 'VALUE')) {
    const hint = cause.message.replace(/^\[[A-Z0-9_]+\]\s*/, '');
    const title = cause.code === 'NO_ROOM'
      ? 'Not enough room for equal gaps'
      : cause.code === 'NO_CHANGE'
        ? 'Already evenly distributed'
        : 'Cannot distribute selection';
    return { title, hint, detail: cause.message, code: cause.code };
  }
  if (command === 'curve-feature-pattern' && isRefusal(cause, 'VALUE')) {
    return friendlyCause(cause);
  }
  if ((command === 'surface-emboss' || command === 'sew' || command === 'project-curve'
    || command === 'surface-extrude' || command === 'surface-revolve' || command === 'surface-loft' || command === 'surface-sweep' || command === 'offset-surface' || command === 'ruled-surface' || command === 'extend-surface' || command === 'cap-surface' || command === 'reverse-surface' || command === 'unstitch-surface' || command === 'untrim-surface' || command === 'trim-surface'
    || command === 'surface-patch' || command === 'chamfer'
    || (command === 'fillet' && isRefusal(cause, 'VALUE') && cause.message.includes('open surface')))
    && isRefusal(cause, 'VALUE', 'BAD_REFERENCE')) {
    const mapped = friendlyCause(cause);
    if (mapped.title !== 'The kernel could not build this') return mapped;
    return {
      title: 'Invalid input',
      hint: cause.message.replace(/^\[[A-Z0-9_]+\]\s*/, ''),
      detail: cause.message,
      code: cause.code,
    };
  }
  if (command === 'split-bed'
    && isRefusal(cause, 'NOT_NEEDED', 'ONE_BODY', 'NO_PRINTER', 'DIRECTION_NOT_AXIS', 'TOO_BIG_TWO_WAYS', 'NO_ROOM', 'BAD_CONNECTOR')) {
    const raw = cause.message.replace(/^\[[A-Z0-9_]+\]\s*/, '');
    const hint = raw ? raw[0].toUpperCase() + raw.slice(1) : raw;
    const title = cause.code === 'NOT_NEEDED' ? 'Part already fits the printer bed' : 'Cannot split part for bed';
    return { title, hint, detail: cause.message, code: cause.code };
  }
  if ((command === 'weld-bead' || command === 'gusset' || command === 'end-cap')
    && isRefusal(cause, 'VALUE', 'GUSSET_PICK', 'CAP_PICK', 'BAD_REFERENCE')) {
    return {
      title: 'Invalid input',
      hint: cause.message.replace(/^\[[A-Z0-9_]+\]\s*/, ''),
      detail: cause.message,
      code: cause.code,
    };
  }
  if (command === 'extrude' && isRefusal(cause, 'BAD_REFERENCE', 'VALUE')) {
    const raw = cause.message.replace(/^\[[A-Z0-9_]+\]\s*/, '');
    const title = raw.startsWith('Extrude region:') ? 'Cannot extrude this region' : 'Invalid input';
    const hint = raw.startsWith('Extrude region:')
      ? raw.replace(/^Extrude region:\s*/, '').replace(/^([a-z])/, (_, c: string) => c.toUpperCase())
      : raw;
    return { title, hint, detail: cause.message, code: cause.code };
  }
  if (command === 'transform-face' && isRefusal(cause, 'BAD_REFERENCE', 'VALUE')) {
    const hint = cause.message.replace(/^\[[A-Z0-9_]+\]\s*/, '');
    return {
      title: cause.code === 'BAD_REFERENCE' ? 'Invalid face selection' : 'Invalid input',
      hint,
      detail: cause.message,
      code: cause.code,
    };
  }
  if (isRefusal(cause, 'PRIMITIVE_SIZE')) {
    return {
      title: 'Invalid dimensions',
      hint: cause.message.replace(/^\[[A-Z0-9_]+\]\s*/, ''),
      detail: cause.message,
      code: cause.code,
    };
  }
  return { title: 'Invalid input', hint: String(cause), detail: '' };
}

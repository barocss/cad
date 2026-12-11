// Project Curve onto Surface command and history editor: projects a 2D sketch or direct curve onto
// one or more target faces of a body (along a direction vector or by closest-point normal projection)
// to create associative 3D NURBS curves riding on the target surface(s).
import { withNode } from '../doc/graph';
import { bodyKeyFor } from '../doc/ids';
import type { BodyRef, ModelNode, ProjectCurveNode, StudioDoc, SweepCurvePath } from '../doc/types';
type ProjectCurveModelNode = Extract<ModelNode, { kind: 'project-curve' }>;
import { directNow } from '../engine/directModule';
import type { BodyResult } from '../engine/evaluate';
import { projectCurveNodeProblem } from '../engine/projectCurve';
import { captureSignatures } from '../engine/references';
import { refusal } from '../engine/refusal';
import { refOf } from './bodyRef';
import type { Command, Ctx, EdgeSel, FaceSel, Field, Values } from './commands';

const HINT = 'Project a 2D sketch or curve onto one or more faces (planar, cylindrical, conical, spherical, or lofted NURBS) to create an associative 3D curve lying on the surface.';
const MAX_FACES = 64;
const OK = { ok: true as const };
const PROJECT_CURVE_CHANGED = { ok: false as const, reason: 'The projected curve feature changed. Select it again.' };
const NO_NAMED_FACE_ERROR = { error: 'Pick a named face on the body.' } as const;
const MAX_FACES_ERROR = { error: `Select at most ${MAX_FACES} target faces.` } as const;
const PICK_TARGET_STEP = { label: 'Target faces', text: 'Click one or more faces on a body', done: false } as const;
const MODE_CLOSEST_STEP = { label: 'Mode', text: 'Closest point', done: true } as const;
const MODE_DIRECTION_STEP = { label: 'Mode', text: 'Along direction', done: true } as const;
const DEFAULT_DIR: readonly [number, number, number] = [0, 0, 1];
const PROJECT_MODE_FIELD: Field = {
  key: 'mode',
  label: 'Projection mode',
  kind: 'choice',
  options: [
    { value: 'along-direction', label: 'Along direction' },
    { value: 'closest-point', label: 'Closest point' },
  ],
};
const PROJECT_DIR_SOURCE_FIELD: Field = {
  key: 'dirSource',
  label: 'Direction',
  kind: 'choice',
  options: [
    { value: 'sketch-normal', label: 'Sketch normal' },
    { value: 'custom', label: 'Custom vector' },
  ],
  when: v => v.mode === 'along-direction',
};
const PROJECT_TRIM_FIELD: Field = {
  key: 'trimToFace',
  label: 'Boundary handling',
  kind: 'choice',
  options: [
    { value: 'yes', label: 'Trim at face boundary' },
    { value: 'no', label: 'Require full face' },
  ],
};
const PROJECT_REPICK_FIELD: Field = {
  key: 'repick',
  label: 'Target faces',
  kind: 'choice',
  options: [
    { value: 'keep', label: 'Keep current' },
    { value: 'pick', label: 'Click faces to update' },
  ],
};
const makeDirFields = (hasSketch: boolean): readonly Field[] => {
  const when = (v: Values) => v.mode === 'along-direction' && (!hasSketch || v.dirSource === 'custom');
  return [
    { key: 'dirX', label: 'Direction X', kind: 'number', step: 0.1, when },
    { key: 'dirY', label: 'Direction Y', kind: 'number', step: 0.1, when },
    { key: 'dirZ', label: 'Direction Z', kind: 'number', step: 0.1, when },
  ];
};
const PROJECT_FIELDS_SKETCH_CREATE: readonly Field[] = [PROJECT_MODE_FIELD, PROJECT_DIR_SOURCE_FIELD, ...makeDirFields(true), PROJECT_TRIM_FIELD];
const PROJECT_FIELDS_SKETCH_EDIT: readonly Field[] = [...PROJECT_FIELDS_SKETCH_CREATE, PROJECT_REPICK_FIELD];
const PROJECT_FIELDS_CURVE_CREATE: readonly Field[] = [PROJECT_MODE_FIELD, ...makeDirFields(false), PROJECT_TRIM_FIELD];
const PROJECT_FIELDS_CURVE_EDIT: readonly Field[] = [...PROJECT_FIELDS_CURVE_CREATE, PROJECT_REPICK_FIELD];

interface FaceTargetPick {
  parent: BodyRef;
  faces: string[];
}

function parseTarget(raw: number | string | undefined): FaceTargetPick | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as FaceTargetPick;
    if (!parsed || !parsed.parent || !Array.isArray(parsed.faces)) return null;
    const faces = parsed.faces.filter((f): f is string => typeof f === 'string' && f.trim().length > 0);
    return faces.length ? { parent: { node: parsed.parent.node, side: parsed.parent.side }, faces } : null;
  } catch {
    return null;
  }
}

function serializeTarget(target: FaceTargetPick): string {
  return JSON.stringify({ parent: target.parent, faces: target.faces });
}

function faceNamesFromPick(body: BodyResult, faceIndex: number): string[] {
  const face = body.mesh.faces[faceIndex];
  if (!face || !face.name) return [];
  if (face.nativeFaces?.length) {
    return [...new Set(face.nativeFaces.map(f => f.name).filter(Boolean))];
  }
  return [...new Set(face.name.split('+').filter(Boolean))];
}

function selectedFacesTarget(ctx: Ctx): FaceTargetPick | string {
  const { faces } = ctx.selection;
  if (!faces.length) return 'Pick one or more target faces on a body.';
  const bodyIdx = faces[0].body;
  if (faces.some(f => f.body !== bodyIdx)) return 'Select target faces on one body.';
  const body = ctx.bodies[bodyIdx];
  if (!body) return 'Target body is not available.';
  const names: string[] = [];
  for (const f of faces) {
    for (const n of faceNamesFromPick(body, f.face)) {
      if (!names.includes(n)) names.push(n);
    }
  }
  if (!names.length) return 'Pick named target faces.';
  if (names.length > MAX_FACES) return `Select at most ${MAX_FACES} target faces.`;
  return { parent: refOf(body), faces: names };
}

type CurveSource =
  | { kind: 'sketch'; index: number; label: string; normal: [number, number, number] }
  | { kind: 'direct'; id: string; label: string; curve: SweepCurvePath };

function selectedCurveSource(ctx: Ctx): CurveSource | string {
  const sketches = ctx.selection.sketches ?? [];
  const directIds = ctx.direct ?? [];
  if (sketches.length === 1 && directIds.length === 0) {
    const idx = sketches[0];
    const node = ctx.doc.nodes[idx];
    if (!node || node.suppressed || (node.kind !== 'sketch' && node.kind !== 'driven-sketch' && node.kind !== 'rounded-rectangle-inset')) {
      return 'Pick a finished sketch or a curve to project.';
    }
    const normal: [number, number, number] = node.kind === 'sketch' && node.plane ? [...node.plane.normal] : [0, 0, 1];
    return { kind: 'sketch', index: idx, label: `Sketch ${idx + 1}`, normal };
  }
  if (directIds.length === 1 && sketches.length === 0) {
    const obj = ctx.doc.direct?.objects.find(o => o.id === directIds[0] && !o.hidden);
    if (!obj || !ctx.doc.direct) return 'Pick a visible curve or finished sketch to project.';
    const direct = directNow();
    if (!direct) return 'Curve tools are still loading; try again in a moment.';
    try {
      const g = direct.geometryOf(ctx.doc.direct, obj);
      if (g.kind !== 'curve') return 'Pick a curve (not a surface) or a finished sketch to project.';
      return {
        kind: 'direct',
        id: obj.id,
        label: obj.name,
        curve: {
          degree: g.degree,
          knots: [...g.knots],
          controlPoints: g.controlPoints.map(p => [p[0], p[1], p[2]] as [number, number, number]),
          weights: [...g.weights],
        },
      };
    } catch {
      return 'The selected curve could not be read.';
    }
  }
  return 'Pick one finished sketch (or one curve) to project onto faces.';
}

/** Selected target faces held in the active command values, for viewport highlight. */
export function projectCurvePicksOf(values: Values): FaceTargetPick | null {
  return parseTarget(values.target);
}

function fieldsOf(hasSketch: boolean, edit: boolean): readonly Field[] {
  if (hasSketch) return edit ? PROJECT_FIELDS_SKETCH_EDIT : PROJECT_FIELDS_SKETCH_CREATE;
  return edit ? PROJECT_FIELDS_CURVE_EDIT : PROJECT_FIELDS_CURVE_CREATE;
}

function parseDirection(v: Values, hasSketch: boolean): [number, number, number] | undefined {
  if (v.mode !== 'along-direction') return undefined;
  if (hasSketch && v.dirSource !== 'custom') return undefined;
  const x = Number(v.dirX), y = Number(v.dirY), z = Number(v.dirZ);
  if (![x, y, z].every(Number.isFinite) || Math.hypot(x, y, z) <= 1e-12) {
    throw refusal('VALUE', 'Project curve: direction vector must be finite and non-zero.');
  }
  return [x, y, z];
}

function pickTargetFace(
  ctx: Ctx,
  v: Values,
  hit: { face: FaceSel | null; edge: EdgeSel | null },
): Values | { error: string } | null {
  if (!hit.face) return null;
  const body = ctx.bodies[hit.face.body];
  if (!body) return null;
  const added = faceNamesFromPick(body, hit.face.face);
  if (!added.length) return NO_NAMED_FACE_ERROR;
  const parent = refOf(body);
  const current = parseTarget(v.target);
  const sameBody = current && current.parent.node === parent.node && current.parent.side === parent.side;
  let faces: string[];
  if (!sameBody) {
    faces = added;
  } else if (added.every(n => current.faces.includes(n))) {
    faces = current.faces.filter(n => !added.includes(n));
  } else {
    faces = [...current.faces, ...added.filter(n => !current.faces.includes(n))];
  }
  if (faces.length > MAX_FACES) return MAX_FACES_ERROR;
  return { ...v, target: faces.length ? serializeTarget({ parent, faces }) : '' };
}

function targetStepText(ctx: Ctx, target: FaceTargetPick | null): { label: string; text: string; done: boolean } {
  if (!target || !target.faces.length) {
    return PICK_TARGET_STEP;
  }
  const key = bodyKeyFor(ctx.doc.nodes, target.parent.node, target.parent.side);
  return {
    label: 'Target faces',
    text: `${target.faces.length} face${target.faces.length === 1 ? '' : 's'} on ${key}`,
    done: true,
  };
}

export const projectCurveCommand: Command = {
  id: 'project-curve',
  label: 'Project curve',
  icon: 'cad-project-curve',
  group: 'create',
  keywords: 'project curve onto surface face wall 3d path closest direction wrap',
  hint: HINT,
  available: ctx => {
    const src = selectedCurveSource(ctx);
    if (typeof src === 'string') return { ok: false, reason: src };
    return OK;
  },
  fields: ctx => {
    const src = selectedCurveSource(ctx);
    return fieldsOf(typeof src !== 'string' && src.kind === 'sketch', false);
  },
  defaults: ctx => {
    const src = selectedCurveSource(ctx);
    const faces = selectedFacesTarget(ctx);
    const hasSketch = typeof src !== 'string' && src.kind === 'sketch';
    const normal = typeof src !== 'string' && src.kind === 'sketch' ? src.normal : DEFAULT_DIR;
    return {
      target: typeof faces === 'string' ? '' : serializeTarget(faces),
      mode: 'along-direction',
      dirSource: hasSketch ? 'sketch-normal' : 'custom',
      dirX: normal[0],
      dirY: normal[1],
      dirZ: normal[2],
      trimToFace: 'yes',
    };
  },
  steps: (ctx, v) => {
    const src = selectedCurveSource(ctx);
    const target = parseTarget(v.target);
    return [
      { label: 'Curve', text: typeof src === 'string' ? src : src.label, done: typeof src !== 'string' },
      targetStepText(ctx, target),
      v.mode === 'closest-point' ? MODE_CLOSEST_STEP : MODE_DIRECTION_STEP,
    ];
  },
  onPick: (ctx, v, hit) => pickTargetFace(ctx, v, hit),
  build(ctx, v) {
    const src = selectedCurveSource(ctx);
    if (typeof src === 'string') throw refusal('BAD_REFERENCE', src);
    const target = parseTarget(v.target);
    if (!target || !target.faces.length) {
      throw refusal('BAD_REFERENCE', 'Project curve: pick one or more target faces on a body.');
    }
    const mode = v.mode === 'closest-point' ? 'closest-point' : 'along-direction';
    const hasSketch = src.kind === 'sketch';
    const direction = parseDirection(v, hasSketch);
    const trimToFace = v.trimToFace !== 'no';
    const node: ProjectCurveNode = {
      kind: 'project-curve',
      parent: { ...target.parent },
      faces: [...target.faces],
      ...(src.kind === 'sketch' ? { sketch: src.index } : { curves: [src.curve] }),
      mode,
      ...(direction ? { direction } : {}),
      ...(trimToFace ? {} : { trimToFace: false }),
      name: src.label,
    };
    const why = projectCurveNodeProblem(node, ctx.doc.nodes);
    if (why) throw refusal('VALUE', why);
    return captureSignatures(withNode(ctx.doc, node), ctx.bodies);
  },
};

export class ProjectCurveEdit implements Command {
  readonly id = 'edit';
  readonly label = 'Edit Project curve';
  readonly icon = 'cad-project-curve';
  readonly group = 'modify';
  readonly hint = HINT;

  constructor(private readonly index: number, private readonly authoredId: string | undefined) {}

  private node(ctx: Ctx): ProjectCurveModelNode {
    const node = ctx.doc.nodes[this.index];
    if (!node || node.kind !== 'project-curve' || node.id !== this.authoredId) {
      throw refusal('BAD_REFERENCE', 'The projected curve feature changed. Select it again.');
    }
    return node;
  }

  available(ctx: Ctx): { ok: true } | { ok: false; reason: string } {
    try {
      this.node(ctx);
      return OK;
    } catch {
      return PROJECT_CURVE_CHANGED;
    }
  }

  fields(ctx: Ctx): readonly Field[] {
    const n = this.node(ctx);
    return fieldsOf(n.sketch !== undefined, true);
  }

  defaults(ctx: Ctx): Values {
    const n = this.node(ctx);
    const hasSketch = n.sketch !== undefined;
    const dir = n.direction ?? DEFAULT_DIR;
    return {
      target: serializeTarget({ parent: n.parent, faces: n.faces }),
      mode: n.mode,
      dirSource: hasSketch && !n.direction ? 'sketch-normal' : 'custom',
      dirX: dir[0],
      dirY: dir[1],
      dirZ: dir[2],
      trimToFace: n.trimToFace === false ? 'no' : 'yes',
      repick: 'keep',
    };
  }

  steps(ctx: Ctx, v: Values): { label: string; text: string; done: boolean }[] {
    const n = this.node(ctx);
    return [
      { label: 'Curve', text: n.name ?? (n.sketch !== undefined ? `Sketch ${n.sketch + 1}` : 'Curve'), done: true },
      targetStepText(ctx, parseTarget(v.target)),
      v.mode === 'closest-point' ? MODE_CLOSEST_STEP : MODE_DIRECTION_STEP,
    ];
  }

  onPick(ctx: Ctx, v: Values, hit: { face: FaceSel | null; edge: EdgeSel | null }): Values | { error: string } | null {
    if (v.repick !== 'pick') return null;
    return pickTargetFace(ctx, v, hit);
  }

  build(ctx: Ctx, v: Values): StudioDoc {
    const before = this.node(ctx);
    const target = parseTarget(v.target);
    if (!target || !target.faces.length) {
      throw refusal('BAD_REFERENCE', 'Project curve: pick one or more target faces on a body.');
    }
    const mode = v.mode === 'closest-point' ? 'closest-point' : 'along-direction';
    const hasSketch = before.sketch !== undefined;
    const direction = parseDirection(v, hasSketch);
    const trimToFace = v.trimToFace !== 'no';
    const updated: ProjectCurveNode = {
      ...before,
      parent: { ...target.parent },
      faces: [...target.faces],
      mode,
      ...(direction ? { direction } : {}),
      ...(trimToFace ? {} : { trimToFace: false }),
    };
    if (!direction) delete updated.direction;
    if (trimToFace) delete updated.trimToFace;
    const why = projectCurveNodeProblem(updated, ctx.doc.nodes);
    if (why) throw refusal('VALUE', why);
    const nodes = [...ctx.doc.nodes];
    nodes[this.index] = updated;
    return captureSignatures({ ...ctx.doc, nodes }, ctx.bodies);
  }
}

export function projectCurveEditCommand(index: number, node: ProjectCurveModelNode): Command {
  return new ProjectCurveEdit(index, node.id);
}

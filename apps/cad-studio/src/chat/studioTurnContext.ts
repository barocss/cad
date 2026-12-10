import type { Selection } from '@barocss/cad-model/app/commands';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import type { BodyResult, EvalResult } from '@barocss/cad-model/engine/evaluate';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import type { Problem as RefProblem } from '@barocss/cad-model/engine/references';
import type { RenderCamera } from '@barocss/cad-model/engine/render';
import { planeLabel } from '@barocss/cad-model/sketch/plane';
import type { SketchState } from '@barocss/cad-model/sketch/types';
import type { Active } from '../app/commandState';
import type { Section } from '../viewport/sectionView';

export type StudioWorkspaceMode = 'model' | 'sketch' | 'drawing' | 'render';
export type StudioChatPermissions = 'full' | 'propose-only';

export interface StudioCameraContext {
  projection: 'perspective' | 'orthographic';
  eye: [number, number, number];
  target: [number, number, number];
  distance: number;
  yaw: number;
  pitch: number;
  fovY: number;
  backend?: 'webgpu' | 'webgl2';
  displayMode?: string;
}

export interface StudioSectionPlaneContext {
  normal: [number, number, number];
  offset: number;
  axis?: 'x' | 'y' | 'z';
  face?: string;
}

export interface StudioSectionContext {
  mode: 'plane' | 'box' | 'planes' | 'cutout';
  planes: StudioSectionPlaneContext[];
  exact?: boolean;
  excludedInstances?: string[];
}

export interface StudioVertexSelection {
  body: string;
  at: [number, number, number];
}

export interface StudioSelectionContext {
  faces: string[];
  edges: string[];
  vertices: StudioVertexSelection[];
  bodies: string[];
  instances: string[];
  direct: string[];
  sketches?: number[];
  truncated?: boolean;
}

export type StudioDiagnosticSource =
  | 'worker'
  | 'evaluation'
  | 'body'
  | 'assembly'
  | 'reference'
  | 'command'
  | 'sketch';

export interface StudioDiagnosticItem {
  severity: 'error' | 'warning';
  source: StudioDiagnosticSource;
  title: string;
  hint?: string;
  code?: string;
  feature?: string;
  body?: string;
}

export interface StudioDiagnosticsContext {
  busy?: boolean;
  stale?: boolean;
  items: StudioDiagnosticItem[];
  truncated?: boolean;
}

export interface StudioEditorContext {
  editNode?: { index: number; id?: string; kind: string; label?: string };
  activeCommand?: {
    id: string;
    label: string;
    preview: 'busy' | 'ok' | 'error' | 'input';
    placing?: boolean;
    values?: Record<string, number | string>;
  };
  sketch?: {
    plane: string;
    tool: string;
    editNode?: number;
    shapeKind?: string;
    doneCount: number;
    pickedCount: number;
    editDim?: string;
    construct?: boolean;
  };
  inPlace?: boolean;
  marker?: number;
}

/** Compact, strictly bounded studio state envelope sent with every AI chat turn. */
export interface StudioTurnContext {
  version: 1;
  mode: StudioWorkspaceMode;
  camera?: StudioCameraContext;
  section?: StudioSectionContext;
  selection: StudioSelectionContext;
  diagnostics?: StudioDiagnosticsContext;
  editor?: StudioEditorContext;
}

export interface StudioChatModeGuidance {
  mode: StudioWorkspaceMode;
  permissions: StudioChatPermissions;
  banner: string | null;
  placeholder: string;
}

export const STUDIO_CONTEXT_LIMITS = {
  maxSelectionItems: 24,
  maxSectionPlanes: 6,
  maxSectionExcluded: 16,
  maxDiagnostics: 16,
  maxDiagnosticText: 240,
  maxEditorValues: 16,
  maxValueText: 120,
  maxNameText: 120,
  maxSerializedBytes: 16 * 1024,
} as const;

const VALID_MODES = new Set<string>(['model', 'sketch', 'drawing', 'render']);
const VALID_PROJECTIONS = new Set<string>(['perspective', 'orthographic']);
const VALID_BACKENDS = new Set<string>(['webgpu', 'webgl2']);
const VALID_SECTION_MODES = new Set<string>(['plane', 'box', 'planes', 'cutout']);
const VALID_AXES = new Set<string>(['x', 'y', 'z']);
const VALID_SEVERITIES = new Set<string>(['error', 'warning']);
const VALID_DIAG_SOURCES = new Set<string>(['worker', 'evaluation', 'body', 'assembly', 'reference', 'command', 'sketch']);
const VALID_PREVIEWS = new Set<string>(['busy', 'ok', 'error', 'input']);

const r3 = (n: number): number => {
  const v = Math.round(n * 1000) / 1000;
  return Object.is(v, -0) ? 0 : v;
};

const finiteVec3 = (v: readonly number[] | null | undefined): [number, number, number] | null => {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const [x, y, z] = v;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [r3(x), r3(y), r3(z)];
};

const clipText = (text: string, max: number): string => {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

const utf8ByteLength = (text: string): number => new TextEncoder().encode(text).byteLength;

/** Derive the active workspace mode from Studio state flags. */
export function studioWorkspaceMode(state: { sketch: unknown; drawing: boolean; rendering: boolean }): StudioWorkspaceMode {
  if (state.sketch) return 'sketch';
  if (state.drawing) return 'drawing';
  if (state.rendering) return 'render';
  return 'model';
}

/** Compute world camera eye position from a RenderCamera pose (matching OrbitCamera.eye()). */
export function cameraEyeFromRenderCamera(c: Pick<RenderCamera, 'target' | 'distance' | 'yaw' | 'pitch'>): [number, number, number] {
  const cp = Math.cos(c.pitch);
  return [
    r3(c.target[0] + c.distance * cp * Math.cos(c.yaw)),
    r3(c.target[1] + c.distance * cp * Math.sin(c.yaw)),
    r3(c.target[2] + c.distance * Math.sin(c.pitch)),
  ];
}

export function buildCameraContext(
  camera: RenderCamera | null | undefined,
  options?: { eye?: Vec3 | null; backend?: 'webgpu' | 'webgl2' | null; displayMode?: string | null },
): StudioCameraContext | undefined {
  if (!camera) return undefined;
  const target = finiteVec3(camera.target);
  if (!target || !Number.isFinite(camera.distance) || !Number.isFinite(camera.yaw)
    || !Number.isFinite(camera.pitch) || !Number.isFinite(camera.fovY)) return undefined;
  const eye = finiteVec3(options?.eye) ?? cameraEyeFromRenderCamera(camera);
  return {
    projection: camera.ortho ? 'orthographic' : 'perspective',
    eye,
    target,
    distance: r3(camera.distance),
    yaw: r3(camera.yaw),
    pitch: r3(camera.pitch),
    fovY: r3(camera.fovY),
    ...(options?.backend ? { backend: options.backend } : {}),
    ...(options?.displayMode ? { displayMode: clipText(options.displayMode, 40) } : {}),
  };
}

/** Mode-aware chat permissions and UI guidance (replaces blanket blocking in sketch/HUD/drawing/render). */
export function studioChatModeGuidance(mode: StudioWorkspaceMode, activeCommandLabel?: string | null): StudioChatModeGuidance {
  if (mode === 'sketch') {
    return {
      mode,
      permissions: 'propose-only',
      banner: 'Sketch mode · Ask for constraint diagnostics or proposals (direct edits wait until you finish the sketch).',
      placeholder: 'Ask about sketch constraints, dimensions, or propose a change…',
    };
  }
  if (activeCommandLabel) {
    return {
      mode,
      permissions: 'propose-only',
      banner: `${activeCommandLabel} HUD open · Ask for diagnostics or proposals (direct edits wait until Apply or Cancel).`,
      placeholder: `Ask about ${activeCommandLabel} parameters, preview issues, or propose a change…`,
    };
  }
  if (mode === 'drawing') {
    return {
      mode,
      permissions: 'full',
      banner: 'Drawing mode · Ask for GD&T, dimensioning, or sheet layout diagnostics and suggestions.',
      placeholder: 'Ask about drawing issues, tolerances, dimensions, or layout…',
    };
  }
  if (mode === 'render') {
    return {
      mode,
      permissions: 'full',
      banner: 'Render mode · Ask for lighting, material, camera, or appearance adjustments.',
      placeholder: 'Ask about lighting, materials, camera framing, or visual inspection…',
    };
  }
  return {
    mode: 'model',
    permissions: 'full',
    banner: null,
    placeholder: 'Ask for a part or a change…',
  };
}

/** Whether the current studio context restricts AI turns to read/diagnostics/propose-only (L1). */
export function studioContextRequiresProposalOnly(ctx: StudioTurnContext | undefined): boolean {
  return !!ctx && (ctx.mode === 'sketch' || !!ctx.editor?.activeCommand);
}

export interface StudioTurnContextInput {
  doc: StudioDoc;
  evaluated?: StudioDoc;
  bodies: readonly BodyResult[];
  fresh: boolean;
  busy: boolean;
  sketch: SketchState | null;
  drawing: boolean;
  rendering: boolean;
  camera: RenderCamera | null;
  cameraEye?: Vec3 | null;
  backend?: 'webgpu' | 'webgl2' | null;
  displayMode?: string | null;
  section: Section | null;
  sectionExact?: boolean;
  excludedSectionInstances?: readonly string[];
  selection: Selection;
  instanceSelection: readonly string[];
  directSelection: readonly string[];
  workerFailure: FriendlyError | null;
  evaluationResult?: EvalResult | null;
  assemblyProblems?: readonly { mate: string; reason: string }[];
  referenceProblems?: readonly RefProblem[];
  activeCommand: Active | null;
  editNode: number | null;
  sketchIssue?: { reason: string } | null;
  inPlace?: boolean;
  marker?: number | null;
}

function capStrings(values: readonly string[], limit: number, maxLen: number): { items: string[]; truncated: boolean } {
  const out: string[] = [];
  const seen = new Set<string>();
  let truncated = false;
  for (const raw of values) {
    const clean = clipText(raw, maxLen);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    if (out.length < limit) out.push(clean);
    else truncated = true;
  }
  return { items: out, truncated };
}

function buildSectionContext(
  section: Section | null,
  exact?: boolean,
  excludedInstances?: readonly string[],
): StudioSectionContext | undefined {
  if (!section || !section.planes.length) return undefined;
  const planes: StudioSectionPlaneContext[] = [];
  for (const p of section.planes.slice(0, STUDIO_CONTEXT_LIMITS.maxSectionPlanes)) {
    const normal = finiteVec3(p.normal);
    if (!normal || !Number.isFinite(p.offset)) continue;
    planes.push({
      normal,
      offset: r3(p.offset),
      ...(p.axis ? { axis: p.axis } : {}),
      ...(p.face ? { face: clipText(p.face, STUDIO_CONTEXT_LIMITS.maxNameText) } : {}),
    });
  }
  if (!planes.length) return undefined;
  const excluded = excludedInstances?.length
    ? capStrings(excludedInstances, STUDIO_CONTEXT_LIMITS.maxSectionExcluded, STUDIO_CONTEXT_LIMITS.maxNameText).items
    : [];
  return {
    mode: section.mode,
    planes,
    ...(exact ? { exact: true } : {}),
    ...(excluded.length ? { excludedInstances: excluded } : {}),
  };
}

function buildSelectionContext(
  input: Pick<StudioTurnContextInput, 'doc' | 'bodies' | 'fresh' | 'selection' | 'instanceSelection' | 'directSelection'>,
): StudioSelectionContext {
  const { doc, bodies, fresh, selection, instanceSelection, directSelection } = input;
  const max = STUDIO_CONTEXT_LIMITS.maxSelectionItems;
  const nameMax = STUDIO_CONTEXT_LIMITS.maxNameText;

  const rawFaces = fresh
    ? selection.faces.flatMap(f => {
      const n = bodies[f.body]?.mesh.faces[f.face]?.name.split('+')[0];
      return n ? [n] : [];
    })
    : [];
  const rawEdges = fresh
    ? selection.edges.flatMap(e => {
      const n = bodies[e.body]?.mesh.edges[e.edge]?.names[0];
      return n ? [n] : [];
    })
    : [];
  const rawBodies = fresh
    ? selection.bodies.flatMap(b => (bodies[b]?.key ? [bodies[b].key] : []))
    : [];

  const faces = capStrings(rawFaces, max, nameMax);
  const edges = capStrings(rawEdges, max, nameMax);
  const bodyKeys = capStrings(rawBodies, max, nameMax);

  const vertices: StudioVertexSelection[] = [];
  let verticesTruncated = false;
  if (fresh && selection.vertices?.length) {
    for (const v of selection.vertices) {
      const bodyKey = bodies[v.body]?.key ?? `body#${v.body}`;
      const at = finiteVec3(v.at);
      if (!at) continue;
      if (vertices.length < max) vertices.push({ body: clipText(bodyKey, nameMax), at });
      else verticesTruncated = true;
    }
  }

  const instanceNames = instanceSelection.map(id => {
    const inst = doc.instances?.find(item => item.id === id);
    return inst?.name ? `${id} (${inst.name})` : id;
  });
  const instances = capStrings(instanceNames, max, nameMax);

  const directNames = directSelection.map(id => {
    const obj = doc.direct?.objects.find(item => item.id === id);
    return obj?.name ? `${id} (${obj.name})` : id;
  });
  const direct = capStrings(directNames, max, nameMax);

  const rawSketches = selection.sketches ?? [];
  const sketches = rawSketches.filter(n => Number.isInteger(n) && n >= 0).slice(0, max);
  const sketchesTruncated = rawSketches.length > max;

  const truncated = faces.truncated || edges.truncated || bodyKeys.truncated
    || verticesTruncated || instances.truncated || direct.truncated || sketchesTruncated;

  return {
    faces: faces.items,
    edges: edges.items,
    vertices,
    bodies: bodyKeys.items,
    instances: instances.items,
    direct: direct.items,
    ...(sketches.length ? { sketches } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

function pushDiagnostic(
  items: StudioDiagnosticItem[],
  item: StudioDiagnosticItem,
  state: { truncated: boolean },
) {
  if (items.length >= STUDIO_CONTEXT_LIMITS.maxDiagnostics) {
    state.truncated = true;
    return;
  }
  const maxText = STUDIO_CONTEXT_LIMITS.maxDiagnosticText;
  const title = clipText(item.title, maxText);
  if (!title) return;
  items.push({
    severity: item.severity,
    source: item.source,
    title,
    ...(item.hint ? { hint: clipText(item.hint, maxText) } : {}),
    ...(item.code ? { code: clipText(item.code, 64) } : {}),
    ...(item.feature ? { feature: clipText(item.feature, 80) } : {}),
    ...(item.body ? { body: clipText(item.body, 80) } : {}),
  });
}

function buildDiagnosticsContext(input: StudioTurnContextInput): StudioDiagnosticsContext | undefined {
  const items: StudioDiagnosticItem[] = [];
  const state = { truncated: false };

  if (input.workerFailure) {
    pushDiagnostic(items, {
      severity: 'error',
      source: 'worker',
      title: input.workerFailure.title,
      hint: input.workerFailure.hint || input.workerFailure.detail,
      code: input.workerFailure.code,
      feature: input.workerFailure.feature,
    }, state);
  }

  if (input.evaluationResult && !input.evaluationResult.ok) {
    const err = input.evaluationResult.error;
    pushDiagnostic(items, {
      severity: 'error',
      source: 'evaluation',
      title: err.title,
      hint: err.hint || err.detail,
      code: err.code,
      feature: err.feature,
    }, state);
  }

  if (input.activeCommand?.error) {
    const err = input.activeCommand.error;
    pushDiagnostic(items, {
      severity: 'error',
      source: 'command',
      title: err.title,
      hint: err.hint || err.detail,
      code: err.code,
      feature: input.activeCommand.cmd.id,
    }, state);
  }
  if (input.activeCommand?.flangeFlatWarning) {
    pushDiagnostic(items, {
      severity: 'warning',
      source: 'command',
      title: input.activeCommand.flangeFlatWarning.reason,
      feature: input.activeCommand.cmd.id,
    }, state);
  }

  if (input.sketchIssue?.reason) {
    pushDiagnostic(items, {
      severity: 'warning',
      source: 'sketch',
      title: input.sketchIssue.reason,
    }, state);
  }

  for (const [index, node] of input.doc.nodes.entries()) {
    const held = (node as { held?: string }).held;
    if (typeof held === 'string' && held.trim()) {
      pushDiagnostic(items, {
        severity: 'warning',
        source: 'reference',
        title: `Held feature #${index} (${node.kind}): ${held}`,
        feature: node.id ?? `n${index}`,
      }, state);
    }
  }

  for (const problem of input.referenceProblems ?? []) {
    pushDiagnostic(items, {
      severity: 'warning',
      source: 'reference',
      title: `${problem.where}: unresolved reference ${problem.name}`,
      hint: problem.reason ?? (problem.candidates.length ? `${problem.candidates.length} candidate(s)` : undefined),
      feature: problem.node !== null ? `n${problem.node}` : undefined,
    }, state);
  }

  for (const problem of input.assemblyProblems ?? []) {
    pushDiagnostic(items, {
      severity: 'warning',
      source: 'assembly',
      title: `Mate ${problem.mate}: ${problem.reason}`,
      feature: problem.mate,
    }, state);
  }

  if (input.fresh) {
    for (const body of input.bodies) {
      for (const note of body.notes ?? []) {
        if (!note.warning) continue;
        pushDiagnostic(items, {
          severity: 'warning',
          source: 'body',
          title: note.text,
          body: body.key,
        }, state);
      }
      if (body.flatRefused) {
        pushDiagnostic(items, {
          severity: 'warning',
          source: 'body',
          title: `Flat pattern refused: ${body.flatRefused}`,
          body: body.key,
        }, state);
      }
      if (body.lumpTouch?.length) {
        pushDiagnostic(items, {
          severity: 'warning',
          source: 'body',
          title: `Non-manifold touching lumps (${body.lumpTouch.length} pair${body.lumpTouch.length === 1 ? '' : 's'})`,
          body: body.key,
        }, state);
      }
    }
  }

  const stale = !input.fresh && !input.busy;
  if (!items.length && !input.busy && !stale) return undefined;
  return {
    ...(input.busy ? { busy: true } : {}),
    ...(stale ? { stale: true } : {}),
    items,
    ...(state.truncated ? { truncated: true } : {}),
  };
}

function buildEditorContext(input: StudioTurnContextInput): StudioEditorContext | undefined {
  const editor: StudioEditorContext = {};
  let hasAny = false;

  if (input.editNode !== null && input.editNode >= 0 && input.editNode < input.doc.nodes.length) {
    const node = input.doc.nodes[input.editNode];
    const name = (node as { name?: string }).name;
    editor.editNode = {
      index: input.editNode,
      ...(node.id ? { id: clipText(node.id, 64) } : {}),
      kind: clipText(node.kind, 64),
      ...(typeof name === 'string' && name.trim() ? { label: clipText(name, 80) } : {}),
    };
    hasAny = true;
  }

  if (input.activeCommand) {
    const values: Record<string, number | string> = {};
    let count = 0;
    for (const [key, raw] of Object.entries(input.activeCommand.values ?? {})) {
      if (count >= STUDIO_CONTEXT_LIMITS.maxEditorValues) break;
      if (typeof raw === 'number') {
        if (!Number.isFinite(raw)) continue;
        values[clipText(key, 48)] = r3(raw);
        count++;
      } else if (typeof raw === 'string') {
        // Skip raw serialized JSON blobs or large uploaded file payloads (e.g. font descriptors).
        if (raw.length > 512) continue;
        values[clipText(key, 48)] = clipText(raw, STUDIO_CONTEXT_LIMITS.maxValueText);
        count++;
      }
    }
    editor.activeCommand = {
      id: clipText(input.activeCommand.cmd.id, 64),
      label: clipText(input.activeCommand.cmd.label, 80),
      preview: input.activeCommand.preview,
      ...(input.activeCommand.placing ? { placing: true } : {}),
      ...(count > 0 ? { values } : {}),
    };
    hasAny = true;
  }

  if (input.sketch) {
    editor.sketch = {
      plane: clipText(planeLabel(input.sketch.plane), 64),
      tool: clipText(input.sketch.tool, 32),
      ...(input.sketch.editNode !== undefined ? { editNode: input.sketch.editNode } : {}),
      ...(input.sketch.shape ? { shapeKind: clipText(input.sketch.shape.kind, 32) } : {}),
      doneCount: input.sketch.done?.length ?? 0,
      pickedCount: input.sketch.picked?.length ?? 0,
      ...(input.sketch.editDim ? { editDim: clipText(input.sketch.editDim, 48) } : {}),
      ...(input.sketch.construct ? { construct: true } : {}),
    };
    hasAny = true;
  }

  if (input.inPlace) {
    editor.inPlace = true;
    hasAny = true;
  }
  if (input.marker !== null && input.marker !== undefined) {
    editor.marker = input.marker;
    hasAny = true;
  }

  return hasAny ? editor : undefined;
}

/** Build a compact, strictly bounded StudioTurnContext envelope. */
export function buildStudioTurnContext(input: StudioTurnContextInput): StudioTurnContext {
  const mode = studioWorkspaceMode({ sketch: input.sketch, drawing: input.drawing, rendering: input.rendering });
  const camera = buildCameraContext(input.camera, {
    eye: input.cameraEye,
    backend: input.backend,
    displayMode: input.displayMode,
  });
  const section = buildSectionContext(input.section, input.sectionExact, input.excludedSectionInstances);
  const selection = buildSelectionContext(input);
  const diagnostics = buildDiagnosticsContext(input);
  const editor = buildEditorContext(input);

  const ctx: StudioTurnContext = {
    version: 1,
    mode,
    ...(camera ? { camera } : {}),
    ...(section ? { section } : {}),
    selection,
    ...(diagnostics ? { diagnostics } : {}),
    ...(editor ? { editor } : {}),
  };

  return enforceSerializedBudget(ctx);
}

function enforceSerializedBudget(ctx: StudioTurnContext): StudioTurnContext {
  const limit = STUDIO_CONTEXT_LIMITS.maxSerializedBytes;
  if (utf8ByteLength(JSON.stringify(ctx)) <= limit) return ctx;

  const trimmed: StudioTurnContext = structuredClone(ctx);
  if (trimmed.editor?.activeCommand?.values) {
    delete trimmed.editor.activeCommand.values;
  }
  while (utf8ByteLength(JSON.stringify(trimmed)) > limit && trimmed.diagnostics && trimmed.diagnostics.items.length > 4) {
    trimmed.diagnostics.items.pop();
    trimmed.diagnostics.truncated = true;
  }
  while (utf8ByteLength(JSON.stringify(trimmed)) > limit) {
    let shrank = false;
    for (const key of TRIM_SELECTION_KEYS) {
      if (trimmed.selection[key].length > 4) {
        trimmed.selection[key] = trimmed.selection[key].slice(0, Math.max(4, Math.floor(trimmed.selection[key].length / 2)));
        trimmed.selection.truncated = true;
        shrank = true;
      }
    }
    if (trimmed.selection.vertices.length > 4) {
      trimmed.selection.vertices = trimmed.selection.vertices.slice(0, Math.max(4, Math.floor(trimmed.selection.vertices.length / 2)));
      trimmed.selection.truncated = true;
      shrank = true;
    }
    if (!shrank) break;
  }
  return trimmed;
}

const TRIM_SELECTION_KEYS = ['faces', 'edges', 'bodies', 'instances', 'direct'] as const;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isFiniteVec3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n));
const isBoundedStrings = (v: unknown, maxItems: number, maxLen: number): v is string[] =>
  Array.isArray(v) && v.length <= maxItems && v.every(s => typeof s === 'string' && s.length <= maxLen);

/** Validate a StudioTurnContext payload on the server; returns an error message or null when valid. */
export function checkStudioTurnContext(value: unknown): string | null {
  if (value === undefined) return null;
  if (!isRecord(value)) return '"studioContext" must be an object.';
  if (value.version !== 1) return '"studioContext.version" must be 1.';
  if (typeof value.mode !== 'string' || !VALID_MODES.has(value.mode)) return '"studioContext.mode" must be model, sketch, drawing, or render.';

  if (value.camera !== undefined) {
    if (!isRecord(value.camera)) return '"studioContext.camera" must be an object.';
    if (typeof value.camera.projection !== 'string' || !VALID_PROJECTIONS.has(value.camera.projection)) return '"studioContext.camera.projection" must be perspective or orthographic.';
    if (!isFiniteVec3(value.camera.eye) || !isFiniteVec3(value.camera.target)) return '"studioContext.camera" eye and target must be finite 3D vectors.';
    for (const k of ['distance', 'yaw', 'pitch', 'fovY'] as const) {
      if (typeof value.camera[k] !== 'number' || !Number.isFinite(value.camera[k])) return `"studioContext.camera.${k}" must be a finite number.`;
    }
    if (value.camera.backend !== undefined && (typeof value.camera.backend !== 'string' || !VALID_BACKENDS.has(value.camera.backend))) {
      return '"studioContext.camera.backend" must be webgpu or webgl2.';
    }
    if (value.camera.displayMode !== undefined && (typeof value.camera.displayMode !== 'string' || value.camera.displayMode.length > 64)) {
      return '"studioContext.camera.displayMode" must be a short string.';
    }
  }

  if (value.section !== undefined) {
    if (!isRecord(value.section)) return '"studioContext.section" must be an object.';
    if (typeof value.section.mode !== 'string' || !VALID_SECTION_MODES.has(value.section.mode)) return '"studioContext.section.mode" is invalid.';
    if (!Array.isArray(value.section.planes) || value.section.planes.length > STUDIO_CONTEXT_LIMITS.maxSectionPlanes) {
      return `"studioContext.section.planes" must have at most ${STUDIO_CONTEXT_LIMITS.maxSectionPlanes} planes.`;
    }
    for (const p of value.section.planes) {
      if (!isRecord(p) || !isFiniteVec3(p.normal) || typeof p.offset !== 'number' || !Number.isFinite(p.offset)) {
        return '"studioContext.section.planes" entries must have finite normal and offset.';
      }
      if (p.axis !== undefined && (typeof p.axis !== 'string' || !VALID_AXES.has(p.axis))) return '"studioContext.section.planes[].axis" must be x, y, or z.';
      if (p.face !== undefined && (typeof p.face !== 'string' || p.face.length > STUDIO_CONTEXT_LIMITS.maxNameText)) return '"studioContext.section.planes[].face" is too long.';
    }
    if (value.section.excludedInstances !== undefined && !isBoundedStrings(value.section.excludedInstances, STUDIO_CONTEXT_LIMITS.maxSectionExcluded, STUDIO_CONTEXT_LIMITS.maxNameText)) {
      return '"studioContext.section.excludedInstances" must be a bounded string list.';
    }
  }

  if (!isRecord(value.selection)) return '"studioContext.selection" must be an object.';
  const sel = value.selection;
  const maxSel = STUDIO_CONTEXT_LIMITS.maxSelectionItems;
  const maxName = STUDIO_CONTEXT_LIMITS.maxNameText;
  for (const key of ['faces', 'edges', 'bodies', 'instances', 'direct'] as const) {
    if (!isBoundedStrings(sel[key], maxSel, maxName)) return `"studioContext.selection.${key}" must be a bounded list of names.`;
  }
  if (!Array.isArray(sel.vertices) || sel.vertices.length > maxSel
    || sel.vertices.some(v => !isRecord(v) || typeof v.body !== 'string' || v.body.length > maxName || !isFiniteVec3(v.at))) {
    return '"studioContext.selection.vertices" must be a bounded list of {body, at}.';
  }
  if (sel.sketches !== undefined && (!Array.isArray(sel.sketches) || sel.sketches.length > maxSel || sel.sketches.some(n => typeof n !== 'number' || !Number.isInteger(n) || n < 0))) {
    return '"studioContext.selection.sketches" must be a bounded list of non-negative integers.';
  }

  if (value.diagnostics !== undefined) {
    if (!isRecord(value.diagnostics)) return '"studioContext.diagnostics" must be an object.';
    if (!Array.isArray(value.diagnostics.items) || value.diagnostics.items.length > STUDIO_CONTEXT_LIMITS.maxDiagnostics) {
      return `"studioContext.diagnostics.items" must have at most ${STUDIO_CONTEXT_LIMITS.maxDiagnostics} entries.`;
    }
    for (const item of value.diagnostics.items) {
      if (!isRecord(item) || typeof item.severity !== 'string' || !VALID_SEVERITIES.has(item.severity)
        || typeof item.source !== 'string' || !VALID_DIAG_SOURCES.has(item.source)
        || typeof item.title !== 'string' || !item.title || item.title.length > STUDIO_CONTEXT_LIMITS.maxDiagnosticText) {
        return '"studioContext.diagnostics.items" contains an invalid entry.';
      }
      if (item.hint !== undefined && (typeof item.hint !== 'string' || item.hint.length > STUDIO_CONTEXT_LIMITS.maxDiagnosticText)) return '"studioContext.diagnostics.items[].hint" is invalid.';
      if (item.code !== undefined && (typeof item.code !== 'string' || item.code.length > 64)) return '"studioContext.diagnostics.items[].code" is invalid.';
      if (item.feature !== undefined && (typeof item.feature !== 'string' || item.feature.length > 80)) return '"studioContext.diagnostics.items[].feature" is invalid.';
      if (item.body !== undefined && (typeof item.body !== 'string' || item.body.length > 80)) return '"studioContext.diagnostics.items[].body" is invalid.';
    }
  }

  if (value.editor !== undefined) {
    if (!isRecord(value.editor)) return '"studioContext.editor" must be an object.';
    if (value.editor.editNode !== undefined) {
      const e = value.editor.editNode;
      if (!isRecord(e) || typeof e.index !== 'number' || !Number.isInteger(e.index) || e.index < 0 || typeof e.kind !== 'string' || e.kind.length > 64) {
        return '"studioContext.editor.editNode" is invalid.';
      }
    }
    if (value.editor.activeCommand !== undefined) {
      const c = value.editor.activeCommand;
      if (!isRecord(c) || typeof c.id !== 'string' || c.id.length > 64 || typeof c.label !== 'string' || c.label.length > 80
        || typeof c.preview !== 'string' || !VALID_PREVIEWS.has(c.preview)) {
        return '"studioContext.editor.activeCommand" is invalid.';
      }
      if (c.values !== undefined) {
        if (!isRecord(c.values) || Object.keys(c.values).length > STUDIO_CONTEXT_LIMITS.maxEditorValues) {
          return '"studioContext.editor.activeCommand.values" is invalid.';
        }
        for (const [k, v] of Object.entries(c.values)) {
          if (k.length > 64 || !((typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= STUDIO_CONTEXT_LIMITS.maxValueText))) {
            return '"studioContext.editor.activeCommand.values" contains an invalid entry.';
          }
        }
      }
    }
    if (value.editor.sketch !== undefined) {
      const s = value.editor.sketch;
      if (!isRecord(s) || typeof s.plane !== 'string' || s.plane.length > 64 || typeof s.tool !== 'string' || s.tool.length > 32
        || typeof s.doneCount !== 'number' || !Number.isInteger(s.doneCount) || s.doneCount < 0
        || typeof s.pickedCount !== 'number' || !Number.isInteger(s.pickedCount) || s.pickedCount < 0) {
        return '"studioContext.editor.sketch" is invalid.';
      }
    }
  }

  if (utf8ByteLength(JSON.stringify(value)) > STUDIO_CONTEXT_LIMITS.maxSerializedBytes) {
    return `"studioContext" exceeds the ${STUDIO_CONTEXT_LIMITS.maxSerializedBytes}-byte limit.`;
  }
  return null;
}

const fmtVec = (v: readonly [number, number, number]) => `[${v.join(', ')}]`;

/** Format a StudioTurnContext into a compact prompt section injected on every turn. */
export function formatStudioContextPrompt(ctx: StudioTurnContext): string {
  const lines: string[] = [];
  const modeGuidance = studioContextRequiresProposalOnly(ctx)
    ? ctx.mode === 'sketch'
      ? 'propose-only while sketch is open (diagnose constraints/profiles or propose changes; do not mutate model nodes directly)'
      : `propose-only while ${ctx.editor?.activeCommand?.label ?? 'command'} HUD is open (diagnose preview/parameters or propose changes; do not mutate model nodes directly)`
    : ctx.mode === 'drawing'
      ? 'drawing workspace active (assist with GD&T, tolerances, dimensions, and sheet layout)'
      : ctx.mode === 'render'
        ? 'render workspace active (assist with lighting, materials, appearances, and camera framing)'
        : 'model workspace active';
  lines.push(`Mode: ${ctx.mode} (${modeGuidance}).`);

  if (ctx.camera) {
    const c = ctx.camera;
    const extras = [c.backend, c.displayMode].filter(Boolean).join(', ');
    lines.push(
      `Camera: ${c.projection}, eye ${fmtVec(c.eye)}, target ${fmtVec(c.target)}, dist ${c.distance}, yaw ${c.yaw} rad, pitch ${c.pitch} rad, fovY ${c.fovY} rad${extras ? ` (${extras})` : ''}.`,
    );
  }

  if (ctx.section) {
    const planes = ctx.section.planes
      .map(p => `${p.axis ? `${p.axis.toUpperCase()} ` : ''}n=${fmtVec(p.normal)} offset=${p.offset}${p.face ? ` (${p.face})` : ''}`)
      .join('; ');
    const excl = ctx.section.excludedInstances?.length ? `; excluded: ${ctx.section.excludedInstances.join(', ')}` : '';
    lines.push(`Section: ${ctx.section.mode}${ctx.section.exact ? ' (exact)' : ''} · ${planes}${excl}.`);
  }

  const selParts: string[] = [];
  if (ctx.selection.faces.length) selParts.push(`faces: ${ctx.selection.faces.join(', ')}`);
  if (ctx.selection.edges.length) selParts.push(`edges: ${ctx.selection.edges.join(', ')}`);
  if (ctx.selection.vertices.length) selParts.push(`vertices: ${ctx.selection.vertices.map(v => `${v.body}@${fmtVec(v.at)}`).join(', ')}`);
  if (ctx.selection.bodies.length) selParts.push(`bodies: ${ctx.selection.bodies.join(', ')}`);
  if (ctx.selection.instances.length) selParts.push(`instances: ${ctx.selection.instances.join(', ')}`);
  if (ctx.selection.direct.length) selParts.push(`direct: ${ctx.selection.direct.join(', ')}`);
  if (ctx.selection.sketches?.length) selParts.push(`sketches: ${ctx.selection.sketches.map(i => `n${i}`).join(', ')}`);
  if (selParts.length) {
    lines.push(`Selection: ${selParts.join('; ')}${ctx.selection.truncated ? ' (truncated)' : ''}.`);
  }

  if (ctx.editor) {
    const edParts: string[] = [];
    if (ctx.editor.editNode) {
      const e = ctx.editor.editNode;
      edParts.push(`editing node #${e.index} (${e.kind}${e.id ? `, ${e.id}` : ''}${e.label ? `, "${e.label}"` : ''})`);
    }
    if (ctx.editor.activeCommand) {
      const a = ctx.editor.activeCommand;
      const vals = a.values && Object.keys(a.values).length ? ` values=${JSON.stringify(a.values)}` : '';
      edParts.push(`command HUD "${a.label}" (${a.id}, preview=${a.preview}${a.placing ? ', placing' : ''}${vals})`);
    }
    if (ctx.editor.sketch) {
      const s = ctx.editor.sketch;
      edParts.push(`sketch on ${s.plane} (tool=${s.tool}${s.shapeKind ? `, shape=${s.shapeKind}` : ''}, done=${s.doneCount}, picked=${s.pickedCount}${s.editNode !== undefined ? `, editNode=#${s.editNode}` : ''}${s.editDim ? `, editDim=${s.editDim}` : ''}${s.construct ? ', construction' : ''})`);
    }
    if (ctx.editor.inPlace) edParts.push('in-place assembly edit');
    if (ctx.editor.marker !== undefined) edParts.push(`history rollback marker at #${ctx.editor.marker}`);
    if (edParts.length) lines.push(`Editor: ${edParts.join('; ')}.`);
  }

  if (ctx.diagnostics) {
    const flags = [ctx.diagnostics.busy ? 'busy' : '', ctx.diagnostics.stale ? 'stale/unavailable' : ''].filter(Boolean);
    const diagList = ctx.diagnostics.items.map(d => {
      const where = [d.feature, d.body].filter(Boolean).join('/');
      return `[${d.severity}:${d.source}${where ? `:${where}` : ''}${d.code ? `:${d.code}` : ''}] ${d.title}${d.hint ? ` — ${d.hint}` : ''}`;
    });
    const head = flags.length ? ` (${flags.join(', ')})` : '';
    if (diagList.length) {
      lines.push(`Diagnostics${head}: ${diagList.join(' | ')}${ctx.diagnostics.truncated ? ' (more omitted)' : ''}.`);
    } else if (flags.length) {
      lines.push(`Diagnostics${head}.`);
    }
  }

  return `[Studio context]\n${lines.join('\n')}\n[/Studio context]`;
}

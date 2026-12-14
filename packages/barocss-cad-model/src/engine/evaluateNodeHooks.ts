/**
 * Built-in `FeatureNodeRegistry` evaluation dispatch slots (`#3598`).
 *
 * Migrates per-node-kind evaluation hooks (body notes, body metadata enrichment,
 * single- & multi-body display mesh refinement, friendly error enrichment, projected curve
 * labels, pure rigid placement steps, and preview section/flange hooks) out of `evaluate.ts`
 * into `FeatureNodeRegistry` so built-in nodes and `CadPluginV3` plugin nodes share the exact
 * same registry-driven evaluation dispatch path.
 *
 * Layer discipline (`scripts/check-deps.mjs`):
 *   Imports strictly from `@barocss/cad`, `../doc/*` (layer 0), and `./*` (layer 1).
 *   Higher-layer callbacks (`hasExternalScrewSections`, `nativeSectionCaps`) are injected by
 *   `evaluate.ts` via `ensureBuiltinEvaluateNodeHooks(deps)`.
 */
import {
  queryBrepDisplayMetadata,
  queryFaceEditCapabilities,
  type Brep,
  type CadPartOutput,
  type CadPartSnapshot,
  type HalfRingFilletReferenceRim,
} from '@barocss/cad';
import {
  getFeatureNodeEvaluate,
  registerBuiltinFeatureNodeEvaluate,
  type FeatureNodeEvalNote,
} from '../doc/featureNodeRegistry';
import { bodyKeyFor, featureId, serialOf } from '../doc/ids';
import type { BodyLook, BodyRef, ModelNode, StudioDoc } from '../doc/types';
import { isAnnularReplacementSource } from '../doc/validateFaceEditSources';
import { arcSweepDisplayMesh } from './arcSweepDisplay';
import { arcSweepMixedDisplayMesh, mixedSweepFilletExterior } from './arcSweepMixedDisplay';
import { sheetOf } from './bodyNotes';
import { circularPatternOverlapDiagnostic } from './circularPatternSpan';
import {
  cylinderDisplayMesh,
  draftedSectorDisplayMesh,
  steppedShaftDisplayMesh,
} from './cylinderDisplay';
import type { FriendlyError } from './errors';
import { fastenerLinkNotes } from './fastenerLinks';
import { fastenerSizesOf } from './fastenerSizeRows';
import { loftDisplayMesh, smoothTurnDisplayMesh } from './loftDisplay';
import { canonicalSweepCapSamples, type DisplayMesh } from './mesh';
import {
  angledTopFilletSource,
  nativeAngledTopFilletOf,
  type NativeAngledTopFillet,
} from './nativeAngledTopFillet';
import { nativeBoxTopFilletsOf, type NativeBoxTopFillet } from './nativeBoxTopFillets';
import { nativeFilletPairOf, type NativeFilletPair } from './nativeFilletPair';
import {
  nativeClosedFilletTorusOf,
  nativeClosedFilletTorusPairOf,
  nativeFilletTorusOf,
  nativeFilletTorusPairOf,
  type NativeClosedFilletTorus,
  type NativeFilletTorus,
  type NativeFilletTorusPair,
} from './nativeFilletTorus';
import { nativeVerticalFilletsOf, type NativeVerticalFillet } from './nativeVerticalFillets';

/** Body metadata patch returned by a node's `enrichBody` evaluation slot. */
export interface NodeBodyEnrichment {
  readonly importedLook?: BodyLook;
  readonly nativeFilletTorus?: NativeFilletTorus;
  readonly nativeFilletTorusPair?: NativeFilletTorusPair;
  readonly nativeClosedFilletTorus?: NativeClosedFilletTorus;
  readonly nativeClosedFilletTorusPair?: readonly [NativeClosedFilletTorus, NativeClosedFilletTorus];
  readonly nativeFilletPair?: NativeFilletPair;
  readonly nativeBoxTopFillets?: NativeBoxTopFillet[];
  readonly nativeAngledTopFillet?: NativeAngledTopFillet;
  readonly nativeVerticalFillets?: NativeVerticalFillet[];
  readonly halfRingFilletRims?: readonly HalfRingFilletReferenceRim[];
  readonly [key: string]: unknown;
}

export interface NodeBodyEvalContext {
  readonly node: ModelNode;
  readonly output: CadPartOutput;
  readonly doc: StudioDoc;
  readonly ref?: BodyRef;
}

export interface NodeSingleMeshRefineContext {
  readonly node: ModelNode;
  readonly mesh: DisplayMesh;
  readonly output: CadPartOutput;
  readonly doc: StudioDoc;
  readonly ref?: BodyRef;
  readonly revision: number;
}

export type MultiMeshRefinePass = 'loft' | 'smooth-turn' | 'preview-smooth-turn';

export interface NodeMultiMeshRefineContext {
  readonly pass: MultiMeshRefinePass;
  readonly node: ModelNode;
  readonly mesh: DisplayMesh;
  readonly output: CadPartOutput;
  readonly doc: StudioDoc;
  readonly ref: BodyRef;
  readonly totalBodies: number;
  readonly scope?: number | 'screw';
}

export interface NodeErrorFormatContext {
  readonly node: ModelNode;
  readonly error: FriendlyError;
  readonly doc: StudioDoc;
}

export interface RigidPlacementStep {
  readonly parent: BodyRef;
  readonly apply: (
    m: readonly number[],
    t: readonly [number, number, number],
  ) => { readonly m: number[]; readonly t: [number, number, number] };
}

export interface PreviewSectionCapsContext {
  readonly node: ModelNode;
  readonly nodeIndex: number;
  readonly brep: Brep;
  readonly mesh: DisplayMesh;
  readonly doc: StudioDoc;
}

export interface PreviewAdvisoryBodyLike {
  readonly key: string;
  readonly ref?: BodyRef;
  flangePreviewFlat?: { status: 'available' } | { status: 'refused'; reason: string };
}

export interface PreviewAdvisoryContext {
  readonly node: ModelNode;
  readonly tail: number;
  readonly flangeFeature: string | undefined;
  readonly doc: StudioDoc;
  readonly snapshot: CadPartSnapshot;
  readonly bodies: readonly PreviewAdvisoryBodyLike[];
}

export interface EvaluateNodeHookDeps {
  readonly hasExternalScrewSections: (nodes: readonly ModelNode[], index: number) => boolean;
  readonly nativeSectionCaps: (brep: Brep, mesh: DisplayMesh, serial: number) => readonly unknown[];
}

let activeDeps: EvaluateNodeHookDeps | null = null;
let builtinsRegistered = false;

const filletExteriorMeshes = new WeakMap<DisplayMesh, DisplayMesh>();

function importedSurfaceLook(brep: Brep): BodyLook | undefined {
  const color = brep.bodies[0]?.color;
  const faces = Object.fromEntries(brep.faces.flatMap(f => (f.color && f.name ? [[f.name, f.color]] : [])));
  if (!color && !Object.keys(faces).length) return undefined;
  return { ...(color ? { color } : {}), ...(Object.keys(faces).length ? { faces } : {}) };
}

function refineSweepFillet(
  base: DisplayMesh,
  output: CadPartOutput,
  doc: StudioDoc,
  node: Extract<ModelNode, { kind: 'fillet' }>,
): DisplayMesh {
  const parent = doc.nodes[node.parent.node];
  const reports = output.fillet;
  if (
    parent?.kind !== 'sweep-curve' ||
    parent.mode !== 'exact' ||
    node.radii ||
    node.section ||
    reports?.length !== 1
  ) {
    return base;
  }
  const report = reports[0];
  const sweepId = featureId(doc.nodes, node.parent.node);
  if (report.edges.length !== 2 || !report.edges.every(edge => edge.split('|').includes(`${sweepId}.start`))) {
    return base;
  }
  if (report.patches < 2 || report.patches > 16) return base;
  const capSamples = canonicalSweepCapSamples(output.brep);
  if (!capSamples) return base;
  const cached = filletExteriorMeshes.get(base);
  if (cached) return cached;
  const detail = mixedSweepFilletExterior(base, output.brep, { sweepId, capSamples, patchCount: report.patches });
  const mesh = detail ? { ...base, arcSweepExteriorDetail: detail } : base;
  filletExteriorMeshes.set(base, mesh);
  return mesh;
}

function uprightTubeDisplaySource(nodes: readonly ModelNode[], index: number, brep: Brep): boolean {
  const node = nodes[index];
  if (!node || node.suppressed || node.held) return false;
  const offset = node.kind === 'offset-face' ? node : undefined;
  if (
    offset &&
    (offset.target !== undefined ||
      offset.faces.length !== 1 ||
      offset.parent.side !== 'solid' ||
      !(typeof offset.distance === 'number' && Number.isFinite(offset.distance) && offset.distance !== 0) ||
      !queryFaceEditCapabilities(brep, offset.faces[0], { mode: 'offset', families: ['bore-wall'] }).offset)
  ) {
    return false;
  }
  const holeIndex = offset ? offset.parent.node : index;
  const hole = nodes[holeIndex];
  if (hole?.kind !== 'hole' || !isAnnularReplacementSource(nodes, holeIndex) || hole.suppressed || hole.held) {
    return false;
  }
  const stock = nodes[hole.parent.node];
  if (stock?.kind !== 'extrude' || stock.cutDepth !== undefined) return false;
  const sketch = nodes[stock.sketch];
  return sketch?.kind === 'sketch' && sketch.profile === 'circle' && !sketch.plane && !sketch.on;
}

function rigidTurn(axis: 'x' | 'y' | 'z', deg: number): number[] {
  const k = Math.round(deg / 90);
  if (k * 90 === deg) {
    const turns = ((k % 4) + 4) % 4;
    const c = [1, 0, -1, 0][turns];
    const s = [0, 1, 0, -1][turns];
    return axis === 'x'
      ? [1, 0, 0, 0, c, -s, 0, s, c]
      : axis === 'y'
        ? [c, 0, s, 0, 1, 0, -s, 0, c]
        : [c, -s, 0, s, c, 0, 0, 0, 1];
  }
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const sn = Math.sin(r);
  return axis === 'z'
    ? [c, -sn, 0, sn, c, 0, 0, 0, 1]
    : axis === 'x'
      ? [1, 0, 0, 0, c, -sn, 0, sn, c]
      : [c, 0, sn, 0, 1, 0, -sn, 0, c];
}

function mulMat3(a: readonly number[], b: readonly number[]): number[] {
  const out = Array<number>(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[3 * i + j] = a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j];
    }
  }
  return out;
}

/**
 * Registers all built-in node evaluation slots on `FeatureNodeRegistry` once (idempotent).
 * Always updates the higher-layer dependency callbacks supplied by `evaluate.ts`.
 */
export function ensureBuiltinEvaluateNodeHooks(deps?: EvaluateNodeHookDeps): void {
  if (deps) activeDeps = deps;
  if (builtinsRegistered) return;
  builtinsRegistered = true;

  // library: origin & warning/fastener-link notes
  registerBuiltinFeatureNodeEvaluate('library', {
    collectBodyNotes: rawCtx => {
      const ctx = rawCtx as unknown as NodeBodyEvalContext;
      const lib = ctx.node as Extract<ModelNode, { kind: 'library' }>;
      return [
        {
          text: `From ${lib.library.library} ${lib.library.version}: ${lib.library.part}${lib.library.variant ? ` (${lib.library.variant})` : ''}`,
        },
        ...lib.warnings.map(text => ({ text, warning: true })),
        ...fastenerLinkNotes(lib.library, fastenerSizesOf(ctx.doc)).map(text => ({ text, warning: true })),
      ];
    },
  });

  // circular-pattern: overlap warning diagnostic
  registerBuiltinFeatureNodeEvaluate('circular-pattern', {
    collectBodyNotes: rawCtx => {
      const ctx = rawCtx as unknown as NodeBodyEvalContext;
      const diag = circularPatternOverlapDiagnostic(ctx.node as Extract<ModelNode, { kind: 'circular-pattern' }>);
      return diag ? [{ text: diag.text, warning: true }] : [];
    },
  });

  // fillet: native torus/pair/box/angled/vertical descriptors + sweep-rim display refinement
  registerBuiltinFeatureNodeEvaluate('fillet', {
    enrichBody: rawCtx => {
      const ctx = rawCtx as unknown as NodeBodyEvalContext;
      const node = ctx.node as Extract<ModelNode, { kind: 'fillet' }>;
      const o = ctx.output;
      const nativeFilletTorus =
        !node.radii && !node.section && node.sigs?.[node.edges[0]]?.k === 'curve'
          ? nativeFilletTorusOf(o)
          : undefined;
      const nativeFilletTorusPair =
        !node.radii &&
        !node.section &&
        node.edges.length === 2 &&
        node.edges[0] !== node.edges[1] &&
        node.edges.every(
          edge => node.sigs?.[edge]?.k === 'curve' && node.sigs[edge].n === undefined && o.filletTargets?.includes(edge),
        )
          ? nativeFilletTorusPairOf(o)
          : undefined;
      const closedRimCount =
        !node.radii &&
        !node.section &&
        (node.edges.length === 2 || node.edges.length === 4) &&
        new Set(node.edges).size === node.edges.length &&
        node.edges.every(
          edge =>
            node.sigs?.[edge]?.k === 'curve' &&
            node.sigs[edge].n === 2 &&
            node.sigs[edge].d === undefined &&
            node.sigs[edge].r === undefined &&
            o.filletTargets?.includes(edge),
        )
          ? node.edges.length / 2
          : 0;
      const nativeClosedFilletTorus = closedRimCount === 1 ? nativeClosedFilletTorusOf(o) : undefined;
      const nativeClosedFilletTorusPair = closedRimCount === 2 ? nativeClosedFilletTorusPairOf(o) : undefined;
      const nativeFilletPair =
        !node.radii && !node.section && node.edges.length === 2 && node.edges.every(edge => node.sigs?.[edge]?.k === 'line')
          ? nativeFilletPairOf(o)
          : undefined;
      const nativeBoxTopFillets =
        typeof node.radius === 'number' &&
        !node.radii &&
        !node.section &&
        node.edges.length === 4 &&
        node.edges.every(edge => node.sigs?.[edge]?.k === 'line')
          ? nativeBoxTopFilletsOf(o)
          : undefined;
      const angledSource = ctx.ref ? angledTopFilletSource(ctx.doc.nodes, ctx.ref.node) : undefined;
      const nativeAngledTopFillet = angledSource ? nativeAngledTopFilletOf(o, angledSource) : undefined;
      const nativeVerticalFillets =
        typeof node.radius === 'number' &&
        !node.radii &&
        !node.section &&
        node.edges.length === 3 &&
        node.edges.every(edge => node.sigs?.[edge]?.k === 'line')
          ? nativeVerticalFilletsOf(o)
          : undefined;

      const patch: Record<string, unknown> = {};
      if (nativeFilletTorus) patch.nativeFilletTorus = nativeFilletTorus;
      if (nativeFilletTorusPair) patch.nativeFilletTorusPair = nativeFilletTorusPair;
      if (nativeClosedFilletTorus) patch.nativeClosedFilletTorus = nativeClosedFilletTorus;
      if (nativeClosedFilletTorusPair) patch.nativeClosedFilletTorusPair = nativeClosedFilletTorusPair;
      if (nativeFilletPair) patch.nativeFilletPair = nativeFilletPair;
      if (nativeBoxTopFillets) patch.nativeBoxTopFillets = nativeBoxTopFillets;
      if (nativeAngledTopFillet) patch.nativeAngledTopFillet = nativeAngledTopFillet;
      if (nativeVerticalFillets) patch.nativeVerticalFillets = nativeVerticalFillets;
      return Object.keys(patch).length > 0 ? patch : undefined;
    },
    refineSingleBodyMesh: rawCtx => {
      const ctx = rawCtx as unknown as NodeSingleMeshRefineContext;
      return refineSweepFillet(ctx.mesh, ctx.output, ctx.doc, ctx.node as Extract<ModelNode, { kind: 'fillet' }>);
    },
  });

  // intersect: half-ring fillet rims metadata + manifold solid error hint
  registerBuiltinFeatureNodeEvaluate('intersect', {
    enrichBody: rawCtx => {
      const ctx = rawCtx as unknown as NodeBodyEvalContext;
      const halfRingFilletRims = queryBrepDisplayMetadata(ctx.output.brep, {
        includeCompactTurn: false,
      }).halfRingFilletRims;
      return halfRingFilletRims ? { halfRingFilletRims } : undefined;
    },
    formatEvalError: rawCtx => {
      const ctx = rawCtx as unknown as NodeErrorFormatContext;
      const { error } = ctx;
      if (
        error.code === 'GEOMETRY' &&
        /^B-rep: analytic Boolean: the result is not a manifold solid \(edge \d+ (?:from [^\n]+ )?has \d+ uses\b/.test(
          error.detail,
        )
      ) {
        return {
          ...error,
          title: 'Intersect could not form a solid',
          hint: 'The attempted intersection contains an edge with an invalid number of adjacent faces.',
        };
      }
      return undefined;
    },
  });

  // chamfer: friendly error enrichment for contact-leaves-face and circle overflow
  registerBuiltinFeatureNodeEvaluate('chamfer', {
    formatEvalError: rawCtx => {
      const ctx = rawCtx as unknown as NodeErrorFormatContext;
      const { error } = ctx;
      if (error.code === 'CONTACT_LEAVES_FACE') {
        return {
          ...error,
          title: 'The chamfer runs off its faces',
          hint: 'At this distance the bevel would run onto the next face. Use a smaller Distance, or finish that edge first.',
        };
      }
      if (/does not fit inside a circle|full round/i.test(error.detail)) {
        return {
          ...error,
          title: 'The chamfer is as large as the circle',
          hint: 'Use a Distance smaller than the circle’s radius.',
        };
      }
      return undefined;
    },
  });

  // import: imported surface colors, stepped-shaft single-body mesh, loft & smooth-turn multi-body meshes
  registerBuiltinFeatureNodeEvaluate('import', {
    isNonHistoryImport: true,
    enrichBody: rawCtx => {
      const ctx = rawCtx as unknown as NodeBodyEvalContext;
      const importedLook = importedSurfaceLook(ctx.output.brep);
      return importedLook ? { importedLook } : undefined;
    },
    refineSingleBodyMesh: rawCtx => {
      const ctx = rawCtx as unknown as NodeSingleMeshRefineContext;
      const node = ctx.node as Extract<ModelNode, { kind: 'import' }>;
      return steppedShaftDisplayMesh(ctx.mesh, ctx.output.brep, ctx.revision, node.step);
    },
    refineBodyMesh: rawCtx => {
      const ctx = rawCtx as unknown as NodeMultiMeshRefineContext;
      if (ctx.pass === 'loft') {
        return ctx.totalBodies === 1 ? loftDisplayMesh(ctx.mesh, ctx.output.brep) : undefined;
      }
      if (ctx.pass === 'smooth-turn') {
        if (ctx.scope === 'screw') return undefined;
        return smoothTurnDisplayMesh(ctx.mesh, ctx.output.brep, undefined, false);
      }
      return undefined;
    },
  });

  // project-curve: custom display name label
  registerBuiltinFeatureNodeEvaluate('project-curve', {
    projectedCurveLabel: node => {
      const name = (node as { name?: unknown }).name;
      return typeof name === 'string' && name.length > 0 ? name : undefined;
    },
  });

  // extrude: circular cylinder display mesh & drafted loop sector display mesh
  registerBuiltinFeatureNodeEvaluate('extrude', {
    refineSingleBodyMesh: rawCtx => {
      const ctx = rawCtx as unknown as NodeSingleMeshRefineContext;
      const node = ctx.node as Extract<ModelNode, { kind: 'extrude' }>;
      const source = ctx.doc.nodes[node.sketch];
      if (source?.kind === 'sketch' && source.profile === 'circle' && !source.plane) {
        return cylinderDisplayMesh(ctx.mesh, ctx.output.brep, ctx.revision);
      }
      if (node.draft && source?.kind === 'sketch' && source.profile === 'loop') {
        return draftedSectorDisplayMesh(ctx.mesh, ctx.output.brep, ctx.revision);
      }
      return undefined;
    },
  });

  // sweep-curve: exact-straight cylinder display & exact arc-sweep mixed display
  registerBuiltinFeatureNodeEvaluate('sweep-curve', {
    refineSingleBodyMesh: rawCtx => {
      const ctx = rawCtx as unknown as NodeSingleMeshRefineContext;
      const node = ctx.node as Extract<ModelNode, { kind: 'sweep-curve' }>;
      if (node.mode === 'exact-straight') {
        return cylinderDisplayMesh(ctx.mesh, ctx.output.brep, ctx.revision);
      }
      if (node.mode === 'exact') {
        const { brep } = ctx.output;
        return arcSweepMixedDisplayMesh(arcSweepDisplayMesh(ctx.mesh, brep), brep);
      }
      return undefined;
    },
  });

  // shaft: 2-step clean shaft display mesh
  registerBuiltinFeatureNodeEvaluate('shaft', {
    refineSingleBodyMesh: rawCtx => {
      const ctx = rawCtx as unknown as NodeSingleMeshRefineContext;
      const node = ctx.node as Extract<ModelNode, { kind: 'shaft' }>;
      if (
        node.steps.length === 2 &&
        !node.rotation &&
        !node.from &&
        node.center.every(value => value === 0) &&
        !node.holes?.length &&
        !node.chamfers?.some(Boolean) &&
        node.steps.every(step => !step.fillet && !step.undercut && !step.grooves?.length && !step.keyseats?.length)
      ) {
        return steppedShaftDisplayMesh(ctx.mesh, ctx.output.brep, ctx.revision, undefined);
      }
      return undefined;
    },
  });

  // hole & offset-face: upright annular tube cylinder display refinement
  const refineUprightTube = (rawCtx: Readonly<Record<string, unknown>>): DisplayMesh | undefined => {
    const ctx = rawCtx as unknown as NodeSingleMeshRefineContext;
    if (ctx.ref && uprightTubeDisplaySource(ctx.doc.nodes, ctx.ref.node, ctx.output.brep)) {
      return cylinderDisplayMesh(ctx.mesh, ctx.output.brep, ctx.revision);
    }
    return undefined;
  };
  registerBuiltinFeatureNodeEvaluate('hole', { refineSingleBodyMesh: refineUprightTube });
  registerBuiltinFeatureNodeEvaluate('offset-face', { refineSingleBodyMesh: refineUprightTube });

  // loft: guided loft display mesh & smooth-turn / external-screw display mesh
  registerBuiltinFeatureNodeEvaluate('loft', {
    refineBodyMesh: rawCtx => {
      const ctx = rawCtx as unknown as NodeMultiMeshRefineContext;
      const node = ctx.node as Extract<ModelNode, { kind: 'loft' }>;
      if (ctx.pass === 'loft') {
        return ctx.totalBodies === 1 && node.guides ? loftDisplayMesh(ctx.mesh, ctx.output.brep) : undefined;
      }
      if (ctx.pass === 'preview-smooth-turn' && !node.smooth) {
        return undefined;
      }
      const structured = activeDeps ? activeDeps.hasExternalScrewSections(ctx.doc.nodes, ctx.ref.node) : false;
      if (ctx.scope === 'screw' && !structured) return undefined;
      const sections =
        node.smooth && !node.guide && !node.guides && node.sections.every(section => !section.frame)
          ? node.sections.length
          : undefined;
      if (sections === undefined) return undefined;
      return smoothTurnDisplayMesh(ctx.mesh, ctx.output.brep, sections, structured);
    },
  });

  // rotate: pure rigid placement step composer
  registerBuiltinFeatureNodeEvaluate('rotate', {
    rigidPlacementStep: rawNode => {
      const n = rawNode as unknown as Extract<ModelNode, { kind: 'rotate' }>;
      if (typeof n.angle !== 'number' || !Number.isFinite(n.angle) || n.pivot !== undefined) return null;
      if ((n.axis === 'x' || n.axis === 'y') && Math.round(n.angle / 90) * 90 !== n.angle) return null;
      const axis = n.axis;
      const angle = n.angle;
      const step: RigidPlacementStep = {
        parent: n.parent,
        apply: (m, t) => {
          const r = rigidTurn(axis, angle);
          return {
            m: mulMat3(r, m),
            t: [
              r[0] * t[0] + r[1] * t[1] + r[2] * t[2],
              r[3] * t[0] + r[4] * t[1] + r[5] * t[2],
              r[6] * t[0] + r[7] * t[1] + r[8] * t[2],
            ],
          };
        },
      };
      return step;
    },
  });

  // translate: pure rigid placement step composer
  registerBuiltinFeatureNodeEvaluate('translate', {
    rigidPlacementStep: rawNode => {
      const n = rawNode as unknown as Extract<ModelNode, { kind: 'translate' }>;
      if (!Array.isArray(n.offset) || n.offset.length !== 3 || !n.offset.every(v => typeof v === 'number' && Number.isFinite(v))) {
        return null;
      }
      const o = n.offset as [number, number, number];
      const step: RigidPlacementStep = {
        parent: n.parent,
        apply: (m, t) => ({
          m: [...m],
          t: [t[0] + o[0], t[1] + o[1], t[2] + o[2]],
        }),
      };
      return step;
    },
  });

  // split: native section cap trim evidence in section previews
  registerBuiltinFeatureNodeEvaluate('split', {
    previewSectionCaps: rawCtx => {
      const ctx = rawCtx as unknown as PreviewSectionCapsContext;
      if (!activeDeps) return undefined;
      return activeDeps.nativeSectionCaps(ctx.brep, ctx.mesh, serialOf(featureId(ctx.doc.nodes, ctx.nodeIndex)));
    },
  });

  // sheet-flange: opt-in preview flat-pattern advisory
  registerBuiltinFeatureNodeEvaluate('sheet-flange', {
    applyPreviewAdvisory: rawCtx => {
      const ctx = rawCtx as unknown as PreviewAdvisoryContext;
      const { node, tail, flangeFeature, doc, snapshot, bodies } = ctx;
      if (!flangeFeature || node.suppressed || node.held || featureId(doc.nodes, tail) !== flangeFeature) return;
      const outputKey = bodyKeyFor(doc.nodes, tail, 'solid');
      const matches = bodies.map((body, i) => ({ body, i })).filter(({ body }) => body.ref?.node === tail);
      const match = matches.length === 1 ? matches[0] : undefined;
      const out = match ? snapshot.outputs[match.i] : undefined;
      if (
        match &&
        match.body.key === outputKey &&
        match.body.ref?.side === 'solid' &&
        doc.outputs[outputKey]?.node === tail &&
        doc.outputs[outputKey]?.side === 'solid' &&
        out?.sheet
      ) {
        try {
          const flat = sheetOf(out);
          if (flat.flat) match.body.flangePreviewFlat = { status: 'available' };
          else if (flat.flatRefused) match.body.flangePreviewFlat = { status: 'refused', reason: flat.flatRefused };
        } catch {
          // Unexpected advisory failures must not turn a valid constructive preview into a refusal.
        }
      }
    },
  });
}

/** Collects body notes via `FeatureNodeRegistry` evaluation slot for `node` (works identically for built-in & plugin nodes). */
export function collectNodeBodyNotes(ctx: NodeBodyEvalContext | undefined): readonly FeatureNodeEvalNote[] {
  if (!ctx?.node) return [];
  const slot = getFeatureNodeEvaluate(ctx.node.kind);
  if (!slot?.collectBodyNotes) return [];
  return slot.collectBodyNotes(ctx as unknown as Readonly<Record<string, unknown>>);
}

/** Enriches `BodyResult` fields via `FeatureNodeRegistry` evaluation slot for `node` (built-in & plugin unified path). */
export function enrichNodeBody(ctx: NodeBodyEvalContext | undefined): NodeBodyEnrichment | undefined {
  if (!ctx?.node) return undefined;
  const slot = getFeatureNodeEvaluate(ctx.node.kind);
  if (!slot?.enrichBody) return undefined;
  return slot.enrichBody(ctx as unknown as Readonly<Record<string, unknown>>) as NodeBodyEnrichment | undefined;
}

/** Formats node-specific friendly evaluation errors via `FeatureNodeRegistry` evaluation slot (built-in & plugin unified path). */
export function formatNodeEvalError(ctx: NodeErrorFormatContext | undefined): FriendlyError | undefined {
  if (!ctx?.node) return undefined;
  const slot = getFeatureNodeEvaluate(ctx.node.kind);
  if (!slot?.formatEvalError) return undefined;
  return slot.formatEvalError(ctx as unknown as Readonly<Record<string, unknown>>) as FriendlyError | undefined;
}

/** Resolves a projected curve display label via `FeatureNodeRegistry` evaluation slot. */
export function projectedCurveLabelForNode(node: ModelNode | undefined, id: string): string {
  if (node) {
    const slot = getFeatureNodeEvaluate(node.kind);
    const label = slot?.projectedCurveLabel?.(node as unknown as Readonly<Record<string, unknown>>, id);
    if (label) return label;
  }
  return `Projected ${id}`;
}

/** Refines a single-body display mesh via `FeatureNodeRegistry` evaluation slot (built-in & plugin unified path). */
export function refineSingleBodyMeshForNode(ctx: NodeSingleMeshRefineContext): DisplayMesh {
  const slot = getFeatureNodeEvaluate(ctx.node.kind);
  if (!slot?.refineSingleBodyMesh) return ctx.mesh;
  const next = slot.refineSingleBodyMesh(ctx as unknown as Readonly<Record<string, unknown>>) as DisplayMesh | undefined;
  return next ?? ctx.mesh;
}

/** Refines display meshes across a body list via `FeatureNodeRegistry` evaluation slot for `pass` (`'loft' | 'smooth-turn' | 'preview-smooth-turn'`). */
export function refineBodiesViaRegistry<TBody extends { readonly ref?: BodyRef; readonly mesh: DisplayMesh }>(
  bodies: TBody[],
  snapshot: CadPartSnapshot,
  doc: StudioDoc,
  pass: MultiMeshRefinePass,
  scope?: number | 'screw',
): void {
  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i];
    const ref = body.ref;
    if (!ref || (typeof scope === 'number' && ref.node !== scope)) continue;
    const node = doc.nodes[ref.node];
    if (!node) continue;
    const output = snapshot.outputs[i];
    if (!output) continue;
    const slot = getFeatureNodeEvaluate(node.kind);
    if (!slot?.refineBodyMesh) continue;
    const ctx: NodeMultiMeshRefineContext = {
      pass,
      node,
      mesh: body.mesh,
      output,
      doc,
      ref,
      totalBodies: bodies.length,
      scope,
    };
    const next = slot.refineBodyMesh(ctx as unknown as Readonly<Record<string, unknown>>) as DisplayMesh | undefined;
    if (next && next !== body.mesh) {
      bodies[i] = { ...body, mesh: next };
    }
  }
}

/** Extracts a pure rigid placement step via `FeatureNodeRegistry` evaluation slot (`rotate`, `translate`, or custom rigid transform plugin). */
export function rigidPlacementStepForNode(node: ModelNode): RigidPlacementStep | null {
  const slot = getFeatureNodeEvaluate(node.kind);
  if (!slot?.rigidPlacementStep) return null;
  return (slot.rigidPlacementStep(node as unknown as Readonly<Record<string, unknown>>) as RigidPlacementStep | null) ?? null;
}

/** Extracts preview section caps via `FeatureNodeRegistry` evaluation slot. */
export function previewSectionCapsForNode<TCap>(ctx: PreviewSectionCapsContext): readonly TCap[] {
  const slot = getFeatureNodeEvaluate(ctx.node.kind);
  if (!slot?.previewSectionCaps) return [];
  const caps = slot.previewSectionCaps(ctx as unknown as Readonly<Record<string, unknown>>);
  return Array.isArray(caps) ? (caps as readonly TCap[]) : [];
}

/** Applies preview-only advisory hooks via `FeatureNodeRegistry` evaluation slot. */
export function applyPreviewAdvisoryForNode(ctx: PreviewAdvisoryContext): void {
  const slot = getFeatureNodeEvaluate(ctx.node.kind);
  slot?.applyPreviewAdvisory?.(ctx as unknown as Readonly<Record<string, unknown>>);
}

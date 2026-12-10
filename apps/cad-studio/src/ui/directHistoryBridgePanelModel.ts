import type { ModelNode, StudioDoc } from '@barocss/cad-model/doc';
import {
  applyDirectEditToHistory,
  evaluateDoc,
  freezeHistoryToBaseFeature,
  promoteDirectEditToParameter,
  type DirectHistoryResult,
  type FreezeHistoryResult,
} from '@barocss/cad-model/engine';

export interface OutputFaceOption {
  readonly nativeName: string;
  readonly label: string;
}

export interface PromotableDirectNode {
  readonly index: number;
  readonly kind: 'transform-face' | 'fillet' | 'chamfer';
  readonly label: string;
  readonly defaultParamName: string;
}

export const PUSH_PULL_STEP_PRESETS: readonly number[] = [-4, -2, 2, 4] as const;

const PROMOTABLE_KINDS: ReadonlySet<string> = new Set([
  'transform-face',
  'fillet',
  'chamfer',
]);

const DEFAULT_PARAM_PREFIX: Readonly<Record<PromotableDirectNode['kind'], string>> = {
  'transform-face': 'PULL',
  fillet: 'R_FIL',
  chamfer: 'C_CHF',
};

function friendlyFaceLabel(nativeName: string, index: number): string {
  const suffix = nativeName.split('.').slice(1).join('.') || nativeName;
  const cleaned = suffix.replace(/#\d+$/g, '');
  if (cleaned === 'top') return 'Top face';
  if (cleaned === 'bottom') return 'Bottom face';
  if (/^side\d*$/.test(cleaned)) {
    const n = cleaned.replace('side', '');
    return n ? `Side face ${Number(n) + 1}` : 'Side face';
  }
  return `Face ${index + 1} (${cleaned})`;
}

/** Return output keys present in the active document. */
export function listDocumentOutputKeys(doc: StudioDoc): readonly string[] {
  return Object.keys(doc.outputs);
}

/** Discover distinct native face names on a given output body for live direct push-pull. */
export function listOutputFaceOptions(doc: StudioDoc, outputKey: string): readonly OutputFaceOption[] {
  if (!outputKey || !doc.outputs[outputKey]) return [];
  const ev = evaluateDoc(doc, 1, 4, false);
  if (!ev.ok) return [];
  const body = ev.bodies.find((b) => b.key === outputKey) ?? ev.bodies[0];
  if (!body) return [];

  const seen = new Set<string>();
  const out: OutputFaceOption[] = [];
  for (const f of body.mesh.faces) {
    if (f.kind !== 'plane') continue;
    const nativeName = f.nativePlaneName ?? f.name.split('+')[0];
    if (!nativeName || seen.has(nativeName)) continue;
    seen.add(nativeName);
    out.push({
      nativeName,
      label: friendlyFaceLabel(nativeName, out.length),
    });
  }
  return out;
}

/** Find numeric direct-edit nodes in `doc.nodes` eligible for 1-click promotion to a named parameter. */
export function findPromotableDirectNodes(doc: StudioDoc): readonly PromotableDirectNode[] {
  const out: PromotableDirectNode[] = [];
  const existingParams = new Set(Object.keys(doc.parameters));

  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i] as ModelNode & { readonly name?: string };
    if (!PROMOTABLE_KINDS.has(node.kind)) continue;
    if (node.kind === 'transform-face' && (node.mode !== 'normal-offset' || node.faces.length < 2)) continue;

    // Skip nodes already bound to a named parameter
    if (node.kind === 'fillet' && typeof node.radius !== 'number') continue;
    if (node.kind === 'chamfer' && typeof node.distance !== 'number') continue;
    if (node.kind === 'transform-face' && typeof node.distance !== 'number') continue;

    const kind = node.kind as PromotableDirectNode['kind'];
    const prefix = DEFAULT_PARAM_PREFIX[kind];
    let n = 1;
    while (existingParams.has(`${prefix}_${n}`)) n++;
    const defaultParamName = `${prefix}_${n}`;
    existingParams.add(defaultParamName);

    const customName = typeof node.name === 'string' && node.name.trim() ? node.name.trim() : null;
    const label = customName ?? `${kind.replace('-', ' ')} (${i + 1})`;
    out.push({ index: i, kind, label, defaultParamName });
  }
  return out;
}

/** Apply a coalescing direct face push-pull into History (with optional named parameter binding). */
export function runDirectPushPull(
  doc: StudioDoc,
  input: {
    readonly outputKey: string;
    readonly faceName: string;
    readonly distance: number;
    readonly parameterName?: string;
  },
): DirectHistoryResult {
  if (!input.outputKey) throw new Error('Select an output body first.');
  if (!input.faceName) throw new Error('Select a planar face to push/pull.');
  if (!Number.isFinite(input.distance) || Math.abs(input.distance) < 1e-6) {
    throw new Error('Push/pull distance must be a non-zero number.');
  }
  const param = input.parameterName?.trim() || undefined;
  return applyDirectEditToHistory(
    doc,
    {
      kind: 'push-pull-face',
      outputKey: input.outputKey,
      faces: [input.faceName],
      distance: input.distance,
      ...(param ? { parameterName: param } : {}),
    },
    { coalesce: true, validateEval: true },
  );
}

/** Promote an existing direct-edit node to a live named parameter on `doc.parameters`. */
export function runPromoteDirectNode(
  doc: StudioDoc,
  nodeIndex: number,
  parameterName: string,
): StudioDoc {
  const trimmed = parameterName.trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) {
    throw new Error('Parameter name must start with a letter or underscore (e.g. PULL_1).');
  }
  return promoteDirectEditToParameter(doc, nodeIndex, trimmed);
}

/** Collapse an output body's feature history into a single exact lossless `base-feature` B-rep. */
export function runFreezeHistory(
  doc: StudioDoc,
  outputKey: string,
  baseName?: string,
): FreezeHistoryResult {
  if (!outputKey) throw new Error('Select an output body to freeze.');
  return freezeHistoryToBaseFeature(doc, outputKey, baseName?.trim() || undefined);
}

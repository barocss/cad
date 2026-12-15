// Layer-0 pure local coordinate-frame isolation contract & boundary validator (#3903).
// Enforces `frameIsolation: 'local-only'` part boundaries so internal sketches/features cannot
// directly reference world base planes or sibling parts' faces/edges/sketches unless explicitly
// declared via `publishedElements`.
import { featureId } from './ids';
import type {
  LocalDatumFrame,
  ModelNode,
  PartFrameIsolation,
  PartInstance,
  PublishedElement,
  PublishedElementKind,
  StudioDoc,
} from './types';

export const LOCAL_DATUM_FRAME_IDS = Object.freeze({
  origin: 'local:origin',
  x: 'local:x',
  y: 'local:y',
  z: 'local:z',
  xy: 'local:xy',
  yz: 'local:yz',
  zx: 'local:zx',
  xz: 'local:xz',
} as const);

export const PUBLISHED_ELEMENT_KINDS: ReadonlySet<PublishedElementKind> = new Set([
  'sketch',
  'plane',
  'datum',
  'body',
  'axis',
  'point',
  'parameter',
]);

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const LOCAL_PREFIX_ALLOWLIST: ReadonlySet<string> = new Set([
  'local',
  'origin',
  'face',
  'edge',
  'body',
  'datum',
  'curve',
  'slot',
  'section',
  'sketch',
  'shell',
  'vertex',
  'loop',
  'published',
  'http',
  'https',
]);

const WORLD_PREFIX_RE = /^(?:world|root|assembly):/i;
const PUBLISHED_PREFIX_RE = /^published:(.+)$/i;
const PART_QUALIFIED_REF_RE = /^([a-zA-Z0-9_-]+)([/:])(.+)$/;

const SKIP_SCAN_KEYS: ReadonlySet<string> = new Set([
  'id',
  'kind',
  'name',
  'label',
  'text',
  'font',
  'notes',
  'note',
  'description',
  'step',
  'mesh',
  'dxf',
  'svg',
  'content',
  'callout',
  'hint',
  'designation',
  'toleranceClass',
  'standard',
  'standardRef',
  'made',
  'material',
  'color',
  'appearance',
  'hash',
  'sha256',
  'data',
  'positions',
  'indices',
  'normals',
  'points',
  'controlPoints',
  'knots',
  'weights',
]);

const REF_STRING_KEYS: ReadonlySet<string> = new Set([
  'face',
  'faces',
  'edge',
  'edges',
  'targetFace',
  'targetFaces',
  'sourceFace',
  'ref',
  'refA',
  'refB',
  'datum',
  'datumRef',
  'plane',
  'planeRef',
  'planeName',
  'sketchRef',
  'externalRef',
  'axisRef',
  'sourceFeature',
  'target',
  'from',
  'to',
  'path',
  'profile',
  'on',
  'hingeEdge',
  'neutral',
  'neutralFace',
  'axis',
  'body',
  'bodies',
  'tool',
  'tools',
  'support',
  'supports',
  'sketch',
  'reference',
  'base',
  'parent',
  'guide',
  'guides',
  'rail',
  'rails',
  'section',
  'sections',
  'seedFace',
  'limitFace',
  'startFace',
  'endFace',
  'throughFace',
  'facesToRemove',
  'openFaces',
]);

export type FrameIsolationFindingCode = 'PART_ISOLATED_EXTERNAL_REF' | 'VALUE';

export interface FrameIsolationFinding {
  readonly code: FrameIsolationFindingCode;
  readonly partId?: string;
  readonly featureIndex?: number;
  readonly featureId?: string;
  readonly reference?: string;
  readonly reason: string;
  readonly message: string;
}

export interface ValidatePartFrameIsolationOptions {
  readonly partId?: string;
  readonly siblingPartIds?: ReadonlySet<string>;
  readonly publishedElements?: readonly PublishedElement[];
  /** Explicit override (e.g. `PartInstance.frameIsolation`). Defaults to `partDoc.frameIsolation ?? 'shared'`. */
  readonly isolation?: PartFrameIsolation;
}

const GUIDANCE = 'Use local datum planes (local:xy, local:yz, local:zx), an assembly mate, or an explicit publishedElements input instead.';

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Returns the canonical dedicated local coordinate frame owned by a `local-only` part (#3903). */
export function createLocalDatumFrame(partId?: string): LocalDatumFrame {
  return Object.freeze({
    ...(partId !== undefined ? { partId } : {}),
    origin: Object.freeze({ id: 'local:origin' as const, point: Object.freeze([0, 0, 0] as const) }),
    axes: Object.freeze({
      x: Object.freeze({ id: 'local:x' as const, origin: Object.freeze([0, 0, 0] as const), direction: Object.freeze([1, 0, 0] as const) }),
      y: Object.freeze({ id: 'local:y' as const, origin: Object.freeze([0, 0, 0] as const), direction: Object.freeze([0, 1, 0] as const) }),
      z: Object.freeze({ id: 'local:z' as const, origin: Object.freeze([0, 0, 0] as const), direction: Object.freeze([0, 0, 1] as const) }),
    }),
    planes: Object.freeze({
      xy: Object.freeze({ id: 'local:xy' as const, origin: Object.freeze([0, 0, 0] as const), normal: Object.freeze([0, 0, 1] as const), xAxis: Object.freeze([1, 0, 0] as const) }),
      yz: Object.freeze({ id: 'local:yz' as const, origin: Object.freeze([0, 0, 0] as const), normal: Object.freeze([1, 0, 0] as const), xAxis: Object.freeze([0, 1, 0] as const) }),
      zx: Object.freeze({ id: 'local:zx' as const, origin: Object.freeze([0, 0, 0] as const), normal: Object.freeze([0, 1, 0] as const), xAxis: Object.freeze([0, 0, 1] as const) }),
    }),
  });
}

/** Resolves effective frame isolation mode (`'shared'` default for full backward compatibility). */
export function partFrameIsolationOf(
  target: Pick<PartInstance, 'frameIsolation' | 'doc'> | Pick<StudioDoc, 'frameIsolation'> | null | undefined,
): PartFrameIsolation {
  if (!target) return 'shared';
  if (target.frameIsolation === 'local-only') return 'local-only';
  if (target.frameIsolation === 'shared') return 'shared';
  if ('doc' in target && target.doc?.frameIsolation === 'local-only') return 'local-only';
  return 'shared';
}

/** Whether a part instance or document enforces `frameIsolation: 'local-only'`. */
export function isLocalOnlyPart(
  target: Pick<PartInstance, 'frameIsolation' | 'doc'> | Pick<StudioDoc, 'frameIsolation'> | null | undefined,
): boolean {
  return partFrameIsolationOf(target) === 'local-only';
}

export function isValidFrameIsolationValue(value: unknown): value is PartFrameIsolation {
  return value === 'shared' || value === 'local-only';
}

/** Checks whether an external reference is explicitly backed by `publishedElements`. */
export function publishedElementMatches(
  published: readonly PublishedElement[] | undefined,
  query: {
    readonly id?: string;
    readonly sourcePart?: string;
    readonly sourceRef?: string;
    readonly kind?: PublishedElementKind;
  },
): boolean {
  if (!published?.length) return false;
  const wantedRef = query.sourceRef?.trim();
  for (const el of published) {
    if (query.id !== undefined && el.id === query.id) {
      if (query.kind !== undefined && el.kind !== query.kind) continue;
      return true;
    }
    if (
      query.sourcePart !== undefined
      && wantedRef !== undefined
      && wantedRef.length > 0
      && el.sourcePart === query.sourcePart
    ) {
      if (query.kind !== undefined && el.kind !== query.kind) continue;
      if (el.sourceRef === wantedRef || el.id === wantedRef) {
        return true;
      }
    }
  }
  return false;
}

/** Validates `publishedElements` array structure and prototype safety. */
export function validatePublishedElements(
  raw: unknown,
  partId?: string,
): readonly FrameIsolationFinding[] {
  if (raw === undefined) return [];
  const findings: FrameIsolationFinding[] = [];
  const prefix = partId ? `Part "${partId}": ` : '';
  if (!Array.isArray(raw)) {
    const reason = `${prefix}publishedElements must be an array.`;
    return [{ code: 'VALUE', ...(partId ? { partId } : {}), reason, message: `[VALUE] ${reason}` }];
  }
  const seenIds = new Set<string>();
  for (let idx = 0; idx < raw.length; idx++) {
    const entry = raw[idx];
    if (!isRecord(entry)) {
      const reason = `${prefix}publishedElements[${idx}] must be an object.`;
      findings.push({ code: 'VALUE', ...(partId ? { partId } : {}), reason, message: `[VALUE] ${reason}` });
      continue;
    }
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    const kind = entry.kind;
    const sourcePart = typeof entry.sourcePart === 'string' ? entry.sourcePart.trim() : '';
    const sourceRef = typeof entry.sourceRef === 'string' ? entry.sourceRef.trim() : '';
    if (!id || FORBIDDEN_KEYS.has(id)) {
      const reason = `${prefix}publishedElements[${idx}].id must be a valid non-empty identifier.`;
      findings.push({ code: 'VALUE', ...(partId ? { partId } : {}), reason, message: `[VALUE] ${reason}` });
      continue;
    }
    if (seenIds.has(id)) {
      const reason = `${prefix}duplicate publishedElements id "${id}".`;
      findings.push({ code: 'VALUE', ...(partId ? { partId } : {}), reason, message: `[VALUE] ${reason}` });
      continue;
    }
    seenIds.add(id);
    if (!name) {
      const reason = `${prefix}publishedElements["${id}"].name must be non-empty.`;
      findings.push({ code: 'VALUE', ...(partId ? { partId } : {}), reason, message: `[VALUE] ${reason}` });
    }
    if (typeof kind !== 'string' || !PUBLISHED_ELEMENT_KINDS.has(kind as PublishedElementKind)) {
      const reason = `${prefix}publishedElements["${id}"].kind must be one of sketch, plane, datum, body, axis, point, parameter.`;
      findings.push({ code: 'VALUE', ...(partId ? { partId } : {}), reason, message: `[VALUE] ${reason}` });
    }
    if (!sourcePart || FORBIDDEN_KEYS.has(sourcePart)) {
      const reason = `${prefix}publishedElements["${id}"].sourcePart must be a valid non-empty part id.`;
      findings.push({ code: 'VALUE', ...(partId ? { partId } : {}), reason, message: `[VALUE] ${reason}` });
    }
    if (!sourceRef || FORBIDDEN_KEYS.has(sourceRef)) {
      const reason = `${prefix}publishedElements["${id}"].sourceRef must be a valid non-empty reference.`;
      findings.push({ code: 'VALUE', ...(partId ? { partId } : {}), reason, message: `[VALUE] ${reason}` });
    }
    if (entry.targetRef !== undefined) {
      const targetRef = typeof entry.targetRef === 'string' ? entry.targetRef.trim() : '';
      if (!targetRef || FORBIDDEN_KEYS.has(targetRef)) {
        const reason = `${prefix}publishedElements["${id}"].targetRef must be a valid non-empty reference.`;
        findings.push({ code: 'VALUE', ...(partId ? { partId } : {}), reason, message: `[VALUE] ${reason}` });
      } else if (sourceRef && targetRef !== sourceRef) {
        const reason = `${prefix}publishedElements["${id}"].targetRef ("${targetRef}") must match sourceRef ("${sourceRef}").`;
        findings.push({ code: 'VALUE', ...(partId ? { partId } : {}), reason, message: `[VALUE] ${reason}` });
      }
    }
    if (entry.regionIds !== undefined) {
      if (!Array.isArray(entry.regionIds) || entry.regionIds.some(r => typeof r !== 'string' || !r.trim())) {
        const reason = `${prefix}publishedElements["${id}"].regionIds must be an array of non-empty strings.`;
        findings.push({ code: 'VALUE', ...(partId ? { partId } : {}), reason, message: `[VALUE] ${reason}` });
      }
    }
  }
  return findings;
}

function makeIsolatedFinding(
  partId: string | undefined,
  featureIndex: number | undefined,
  fid: string | undefined,
  reference: string,
  detail: string,
): FrameIsolationFinding {
  const scope = partId ? `Part "${partId}" (local-only)` : 'Isolated part (local-only)';
  const where = fid ? ` feature ${fid}` : '';
  const reason = `${scope}${where}: ${detail} (${reference}). ${GUIDANCE}`;
  return {
    code: 'PART_ISOLATED_EXTERNAL_REF',
    ...(partId !== undefined ? { partId } : {}),
    ...(featureIndex !== undefined ? { featureIndex } : {}),
    ...(fid !== undefined ? { featureId: fid } : {}),
    reference,
    reason,
    message: `[PART_ISOLATED_EXTERNAL_REF] ${reason}`,
  };
}

function checkReferenceString(
  raw: string,
  context: {
    readonly partId?: string;
    readonly featureIndex?: number;
    readonly fid?: string;
    readonly siblingPartIds?: ReadonlySet<string>;
    readonly published: readonly PublishedElement[];
    readonly findings: FrameIsolationFinding[];
  },
): void {
  const trimmed = raw.trim();
  if (!trimmed) return;

  // Composite edge references may join two face tokens with '|'. Inspect each segment.
  const segments = trimmed.includes('|') ? trimmed.split('|') : [trimmed];
  for (const segRaw of segments) {
    const seg = segRaw.trim();
    if (!seg) continue;

    if (WORLD_PREFIX_RE.test(seg)) {
      context.findings.push(
        makeIsolatedFinding(
          context.partId,
          context.featureIndex,
          context.fid,
          seg,
          'direct reference to world/assembly coordinate frame or base plane is forbidden',
        ),
      );
      continue;
    }

    const pubMatch = PUBLISHED_PREFIX_RE.exec(seg);
    if (pubMatch) {
      const pubId = pubMatch[1].trim();
      if (!publishedElementMatches(context.published, { id: pubId })) {
        context.findings.push(
          makeIsolatedFinding(
            context.partId,
            context.featureIndex,
            context.fid,
            seg,
            `published element "${pubId}" is not declared in publishedElements`,
          ),
        );
      }
      continue;
    }

    const qual = PART_QUALIFIED_REF_RE.exec(seg);
    if (!qual) continue;
    const [, prefix, sep, rest] = qual;
    const lowerPrefix = prefix.toLowerCase();
    if (LOCAL_PREFIX_ALLOWLIST.has(lowerPrefix)) continue;
    if (context.partId !== undefined && prefix === context.partId) continue;

    const isBaseExternal = lowerPrefix === 'base' && context.partId !== 'base';
    const isKnownSibling = context.siblingPartIds?.has(prefix) ?? false;
    const isImplicitInstancePath = sep === '/' && /^p\d+$/i.test(prefix);
    if (!isBaseExternal && !isKnownSibling && !isImplicitInstancePath) continue;

    const baseRest = rest.split('#')[0];
    if (
      publishedElementMatches(context.published, { sourcePart: prefix, sourceRef: rest })
      || publishedElementMatches(context.published, { sourcePart: prefix, sourceRef: baseRest })
    ) {
      continue;
    }

    context.findings.push(
      makeIsolatedFinding(
        context.partId,
        context.featureIndex,
        context.fid,
        seg,
        `direct reference to external part "${prefix}" geometry is forbidden`,
      ),
    );
  }
}

function scanValueForExternalRefs(
  value: unknown,
  keyName: string | undefined,
  depth: number,
  seen: WeakSet<object>,
  context: {
    readonly partId?: string;
    readonly featureIndex?: number;
    readonly fid?: string;
    readonly siblingPartIds?: ReadonlySet<string>;
    readonly published: readonly PublishedElement[];
    readonly findings: FrameIsolationFinding[];
    readonly skipTopLevelKeys?: ReadonlySet<string>;
  },
): void {
  if (depth > 16 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (keyName === undefined || REF_STRING_KEYS.has(keyName)) {
      checkReferenceString(value, context);
    }
    return;
  }
  if (typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanValueForExternalRefs(value[i], keyName, depth + 1, seen, context);
    }
    return;
  }

  const obj = value as Record<string, unknown>;

  // 1. Explicit world-frame tagging on a plane or node
  if (obj.frame === 'world' || obj.coordinateFrame === 'world' || obj.referenceSpace === 'world' || obj.worldPlane === true) {
    context.findings.push(
      makeIsolatedFinding(
        context.partId,
        context.featureIndex,
        context.fid,
        'world-frame',
        'direct reference to world coordinate frame is forbidden',
      ),
    );
  }

  // 2. Explicit cross-part object reference (e.g. { part: 'p2', face: 'n1.top' }, { part: 'base', body: 'b0' })
  if (typeof obj.part === 'string' && obj.part.trim()) {
    const extPart = obj.part.trim();
    if (context.partId === undefined || extPart !== context.partId) {
      const refCandidate = [obj.face, obj.edge, obj.feature, obj.body, obj.sketch, obj.datum, obj.ref]
        .find((v): v is string => typeof v === 'string' && v.trim().length > 0)?.trim();
      const allowed = publishedElementMatches(context.published, {
        sourcePart: extPart,
        ...(refCandidate ? { sourceRef: refCandidate } : {}),
      });
      if (!allowed) {
        context.findings.push(
          makeIsolatedFinding(
            context.partId,
            context.featureIndex,
            context.fid,
            refCandidate ? `${extPart}/${refCandidate}` : extPart,
            `direct reference to external part "${extPart}" is forbidden`,
          ),
        );
      }
    }
  }

  for (const [k, v] of Object.entries(obj)) {
    if (SKIP_SCAN_KEYS.has(k) || k === 'part') continue;
    if (depth === 0 && context.skipTopLevelKeys?.has(k)) continue;
    scanValueForExternalRefs(v, k, depth + 1, seen, context);
  }
}

/**
 * Validates a single part document against its `frameIsolation` contract (#3903).
 * When effective isolation is `'shared'` (default), only structural value checks run.
 * When effective isolation is `'local-only'`, every direct world-plane or sibling-part
 * reference not backed by `publishedElements` is reported as `PART_ISOLATED_EXTERNAL_REF`.
 */
export function validatePartFrameIsolation(
  partDoc: StudioDoc,
  options: ValidatePartFrameIsolationOptions = {},
): readonly FrameIsolationFinding[] {
  const findings: FrameIsolationFinding[] = [];
  const partId = options.partId;

  if (options.isolation !== undefined && !isValidFrameIsolationValue(options.isolation)) {
    const reason = `${partId ? `Part "${partId}": ` : ''}frameIsolation must be "shared" or "local-only".`;
    findings.push({ code: 'VALUE', ...(partId ? { partId } : {}), reason, message: `[VALUE] ${reason}` });
  }
  if (partDoc.frameIsolation !== undefined && !isValidFrameIsolationValue(partDoc.frameIsolation)) {
    const reason = `${partId ? `Part "${partId}": ` : ''}frameIsolation must be "shared" or "local-only".`;
    findings.push({ code: 'VALUE', ...(partId ? { partId } : {}), reason, message: `[VALUE] ${reason}` });
  }

  findings.push(...validatePublishedElements(partDoc.publishedElements, partId));

  const effectiveIsolation: PartFrameIsolation =
    options.isolation !== undefined && isValidFrameIsolationValue(options.isolation)
      ? options.isolation
      : isValidFrameIsolationValue(partDoc.frameIsolation)
        ? partDoc.frameIsolation
        : 'shared';

  if (effectiveIsolation !== 'local-only') {
    return findings;
  }

  // Child parts inside an assembly (`partId !== undefined`) cannot self-grant external access
  // to sibling parts via their own `partDoc.publishedElements` — authorization comes strictly
  // from the parent assembly's `options.publishedElements`.
  const published: PublishedElement[] = partId !== undefined
    ? [...(options.publishedElements ?? [])]
    : [
        ...(options.publishedElements ?? []),
        ...(Array.isArray(partDoc.publishedElements) ? partDoc.publishedElements.filter(isRecord) as unknown as PublishedElement[] : []),
      ];

  // 1. World-mm route bundles are forbidden inside a local-only part.
  if (Array.isArray(partDoc.routeBundles) && partDoc.routeBundles.length > 0) {
    findings.push(
      makeIsolatedFinding(
        partId,
        undefined,
        undefined,
        `routeBundles[${partDoc.routeBundles.length}]`,
        'world-mm route bundles are forbidden inside a local-only part',
      ),
    );
  }

  // 2. Derived links must be backed by explicit publishedElements.
  if (Array.isArray(partDoc.derivedLinks)) {
    for (const link of partDoc.derivedLinks) {
      if (!isRecord(link)) continue;
      const masterId = typeof link.masterId === 'string' ? link.masterId : '';
      for (const b of Array.isArray(link.bodies) ? link.bodies : []) {
        if (!publishedElementMatches(published, { sourcePart: masterId, sourceRef: b.masterOutputKey, kind: 'body' })) {
          findings.push(
            makeIsolatedFinding(
              partId,
              undefined,
              b.localNodeId,
              `${masterId}/${b.masterOutputKey}`,
              `derived body from "${masterId}" is not backed by publishedElements`,
            ),
          );
        }
      }
      for (const s of Array.isArray(link.sketches) ? link.sketches : []) {
        if (!publishedElementMatches(published, { sourcePart: masterId, sourceRef: s.masterNodeId, kind: 'sketch' })) {
          findings.push(
            makeIsolatedFinding(
              partId,
              undefined,
              s.localNodeId,
              `${masterId}/${s.masterNodeId}`,
              `derived sketch from "${masterId}" is not backed by publishedElements`,
            ),
          );
        }
      }
      for (const p of Array.isArray(link.planes) ? link.planes : []) {
        if (!publishedElementMatches(published, { sourcePart: masterId, sourceRef: p.masterNodeId, kind: 'plane' })) {
          findings.push(
            makeIsolatedFinding(
              partId,
              undefined,
              p.localNodeId,
              `${masterId}/${p.masterNodeId}`,
              `derived plane from "${masterId}" is not backed by publishedElements`,
            ),
          );
        }
      }
    }
  }

  // 3. External reference sets / world datums.
  if (partDoc.references) {
    for (const ref of partDoc.references.references ?? []) {
      if (!publishedElementMatches(published, { id: ref.id }) && !publishedElementMatches(published, { sourceRef: ref.id })) {
        findings.push(
          makeIsolatedFinding(
            partId,
            undefined,
            undefined,
            `reference:${ref.id}`,
            'external reference geometry is forbidden inside a local-only part unless published',
          ),
        );
      }
    }
    for (const d of partDoc.references.datums ?? []) {
      const refOwner = d.of?.reference;
      if (refOwner && !publishedElementMatches(published, { id: d.id, kind: 'datum' }) && !publishedElementMatches(published, { sourcePart: refOwner, sourceRef: d.of?.face ?? d.id })) {
        findings.push(
          makeIsolatedFinding(
            partId,
            undefined,
            undefined,
            `datum:${d.id}`,
            `datum tied to external reference "${refOwner}" is forbidden inside a local-only part`,
          ),
        );
      }
    }
  }

  // 4. Part mate connectors must only anchor to local geometry/datums.
  if (Array.isArray(partDoc.mateConnectors)) {
    for (const mc of partDoc.mateConnectors) {
      if (!mc || !mc.anchor) continue;
      const ctx = { partId, featureIndex: undefined, fid: mc.id, siblingPartIds: options.siblingPartIds, published, findings };
      if (mc.anchor.kind === 'entity') {
        checkReferenceString(mc.anchor.ref, ctx);
      } else if (mc.anchor.kind === 'between') {
        checkReferenceString(mc.anchor.refA, ctx);
        checkReferenceString(mc.anchor.refB, ctx);
      }
    }
  }

  // 5. Inspect every feature node in partDoc.nodes.
  const nodes = Array.isArray(partDoc.nodes) ? partDoc.nodes : [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i] as ModelNode & Record<string, unknown>;
    if (!isRecord(node)) continue;
    const fid = featureId(nodes, i);

    const skipTopLevelKeys = new Set<string>();

    // 5a. Bearing cross-part housingRef (still scan remaining fields on the bearing node below!)
    if (node.kind === 'bearing' && isRecord(node.housingRef)) {
      skipTopLevelKeys.add('housingRef');
      const hr = node.housingRef as { part?: unknown; body?: unknown };
      const extPart = typeof hr.part === 'string' ? hr.part.trim() : '';
      const extBody = typeof hr.body === 'string' ? hr.body.trim() : '';
      if (extPart && (partId === undefined || extPart !== partId)) {
        if (!publishedElementMatches(published, { sourcePart: extPart, sourceRef: extBody || undefined, kind: 'body' })) {
          findings.push(
            makeIsolatedFinding(
              partId,
              i,
              fid,
              extBody ? `${extPart}/${extBody}` : extPart,
              `bearing housingRef targeting external part "${extPart}" is forbidden`,
            ),
          );
        }
      }
    }

    // 5b. Frame following another part's sketch (still scan remaining fields on the frame node below!)
    if (node.kind === 'frame' && isRecord(node.follows) && 'part' in node.follows && typeof node.follows.part === 'string') {
      skipTopLevelKeys.add('follows');
      const follows = node.follows as { part: string; sketch?: unknown; feature?: unknown };
      const extPart = follows.part.trim();
      const extSketch = typeof follows.sketch === 'string'
        ? follows.sketch.trim()
        : typeof follows.feature === 'string'
          ? follows.feature.trim()
          : '';
      if (extPart && (partId === undefined || extPart !== partId)) {
        if (!publishedElementMatches(published, { sourcePart: extPart, sourceRef: extSketch || undefined, kind: 'sketch' })) {
          findings.push(
            makeIsolatedFinding(
              partId,
              i,
              fid,
              extSketch ? `${extPart}/${extSketch}` : extPart,
              `frame following external part "${extPart}" sketch is forbidden`,
            ),
          );
        }
      }
    }

    // 5c. Cross-component derived sketch link (`SketchNode.derivedLink`, #3894, #4040)
    if (node.kind === 'sketch' && isRecord(node.derivedLink)) {
      const dl = node.derivedLink as { sourceComponentId?: unknown; publishedId?: unknown; sourceFeatureId?: unknown };
      const extPart = typeof dl.sourceComponentId === 'string' ? dl.sourceComponentId.trim() : '';
      const pubId = typeof dl.publishedId === 'string' ? dl.publishedId.trim() : '';
      const srcRef = typeof dl.sourceFeatureId === 'string' ? dl.sourceFeatureId.trim() : undefined;
      if (!extPart) {
        findings.push(
          makeIsolatedFinding(
            partId,
            i,
            fid,
            pubId || 'derivedLink',
            'derived sketch link is missing a valid non-empty sourceComponentId',
          ),
        );
      } else {
        skipTopLevelKeys.add('derivedLink');
        if (partId === undefined || extPart !== partId) {
          const allowed = published.some(el =>
            el.kind === 'sketch'
            && el.sourcePart === extPart
            && (pubId.length > 0 ? el.id === pubId : (srcRef !== undefined && el.sourceRef === srcRef)),
          );
          if (!allowed) {
            findings.push(
              makeIsolatedFinding(
                partId,
                i,
                fid,
                pubId ? `${extPart}/${pubId}` : extPart,
                `derived sketch from external component "${extPart}" is not backed by publishedElements`,
              ),
            );
          }
        }
      }
    }

    // 5d. Generic recursive scan across all node reference fields and plane frames
    scanValueForExternalRefs(node, undefined, 0, new WeakSet<object>(), {
      partId,
      featureIndex: i,
      fid,
      siblingPartIds: options.siblingPartIds,
      published,
      findings,
      ...(skipTopLevelKeys.size ? { skipTopLevelKeys } : {}),
    });
  }

  return findings;
}

/**
 * Returns any external references found inside a part's internal feature graph.
 * Guaranteed empty for every valid `local-only` part (assembly mates live outside `partDoc`).
 */
export function partInternalExternalDependencies(
  partDoc: StudioDoc,
  options: Omit<ValidatePartFrameIsolationOptions, 'isolation'> = {},
): readonly FrameIsolationFinding[] {
  return validatePartFrameIsolation(partDoc, { ...options, isolation: 'local-only' })
    .filter(f => f.code === 'PART_ISOLATED_EXTERNAL_REF');
}

/**
 * Collects explicit `publishedElements` declared on `parentDoc` plus each child component's OWN
 * self-published elements (`sourcePart === 'self' || sourcePart === inst.id`) normalized with
 * `sourcePart: inst.id` (#3894). Child entries claiming another sibling's `sourcePart` are ignored.
 */
export function collectAssemblyPublishedElements(
  parentDoc: StudioDoc | undefined,
  inherited: readonly PublishedElement[] = [],
): PublishedElement[] {
  const out: PublishedElement[] = [...inherited];
  if (!isRecord(parentDoc)) return out;
  if (Array.isArray(parentDoc.publishedElements)) {
    for (const el of parentDoc.publishedElements) {
      if (!isRecord(el)) continue;
      const cast = el as unknown as PublishedElement;
      out.push(cast);
      // Root document self-published elements are referenced by child instances as sourceComponentId: 'base' (#4089).
      const sp = typeof el.sourcePart === 'string' ? el.sourcePart.trim() : '';
      if (sp === 'self') {
        out.push({ ...cast, sourcePart: 'base' });
      }
    }
  }
  const instances = Array.isArray(parentDoc.instances) ? parentDoc.instances : [];
  for (const inst of instances) {
    if (!isRecord(inst) || typeof inst.id !== 'string' || !isRecord(inst.doc)) continue;
    const childPub = (inst.doc as StudioDoc).publishedElements;
    if (!Array.isArray(childPub)) continue;
    for (const el of childPub) {
      if (!isRecord(el)) continue;
      const sp = typeof el.sourcePart === 'string' ? el.sourcePart.trim() : '';
      if (sp === 'self' || sp === inst.id) {
        out.push({ ...(el as unknown as PublishedElement), sourcePart: inst.id });
      }
    }
  }
  return out;
}

/**
 * Validates frame isolation across an entire document tree (root doc, all assembly `instances[]`
 * recursively, and `pendingParts`).
 */
export function validateDocumentFrameIsolation(
  doc: StudioDoc,
  seen = new WeakSet<object>(),
  inheritedPublished: readonly PublishedElement[] = [],
  parentSiblingIds?: ReadonlySet<string>,
  selfPartId?: string,
  instanceIsolation?: PartFrameIsolation,
): readonly FrameIsolationFinding[] {
  if (!isRecord(doc) || seen.has(doc)) return [];
  seen.add(doc);

  try {
    const findings: FrameIsolationFinding[] = [];
    const assemblyPublished = collectAssemblyPublishedElements(doc, inheritedPublished);

    // Validate this document itself (including value checks + local-only checks when active)
    findings.push(
      ...validatePartFrameIsolation(doc, {
        partId: selfPartId,
        siblingPartIds: parentSiblingIds,
        publishedElements: inheritedPublished,
        isolation: instanceIsolation,
      }),
    );

    // Validate all assembly instances (each instance is checked under its own partId/sibling/isolation context)
    const instances = Array.isArray(doc.instances) ? doc.instances : [];
    if (instances.length > 0) {
      const allIds = instances
        .filter((inst): inst is PartInstance => isRecord(inst) && typeof inst.id === 'string')
        .map(inst => inst.id);
      for (const inst of instances) {
        if (!isRecord(inst)) continue;
        if (inst.frameIsolation !== undefined && !isValidFrameIsolationValue(inst.frameIsolation)) {
          const reason = `Part "${String(inst.id)}": frameIsolation must be "shared" or "local-only".`;
          findings.push({ code: 'VALUE', partId: String(inst.id), reason, message: `[VALUE] ${reason}` });
        }
        if (!isRecord(inst.doc)) continue;
        const siblingIds = new Set<string>(['base']);
        for (const otherId of allIds) {
          if (otherId !== inst.id) siblingIds.add(otherId);
        }
        const childIsolation = isValidFrameIsolationValue(inst.frameIsolation) ? inst.frameIsolation : undefined;
        findings.push(
          ...validateDocumentFrameIsolation(
            inst.doc as StudioDoc,
            seen,
            assemblyPublished,
            siblingIds,
            inst.id,
            childIsolation,
          ),
        );
      }
    }

    // Validate pending part revisions (preserving sibling part IDs and strictest placed instance isolation)
    if (isRecord(doc.pendingParts)) {
      const allInstIds = instances
        .filter((inst): inst is PartInstance => isRecord(inst) && typeof inst.id === 'string')
        .map(inst => inst.id);
      for (const [pendingId, entry] of Object.entries(doc.pendingParts)) {
        if (!isRecord(entry) || !isRecord(entry.doc)) continue;
        const matchingInstances = instances.filter(i => isRecord(i) && isRecord(i.part) && i.part.id === pendingId);
        const placed = matchingInstances[0];
        const ownIds = new Set(matchingInstances.map(i => i.id));
        const pendingSiblingIds = new Set<string>(['base']);
        for (const otherId of allInstIds) {
          if (!ownIds.has(otherId)) pendingSiblingIds.add(otherId);
        }
        const pendingIso: PartFrameIsolation | undefined = matchingInstances.some(i => partFrameIsolationOf(i) === 'local-only')
          ? 'local-only'
          : placed && isValidFrameIsolationValue(placed.frameIsolation)
            ? placed.frameIsolation
            : undefined;
        findings.push(
          ...validateDocumentFrameIsolation(
            entry.doc as StudioDoc,
            seen,
            assemblyPublished,
            pendingSiblingIds,
            `pending:${pendingId}`,
            pendingIso,
          ),
        );
      }
    }

    return findings;
  } finally {
    seen.delete(doc);
  }
}

/** First frame-isolation validation message across a raw document value, or null when valid (for `validate.ts`). */
export function frameIsolationDocumentProblem(input: unknown): string | null {
  if (!isRecord(input)) return null;
  const [first] = validateDocumentFrameIsolation(input as unknown as StudioDoc);
  return first ? first.message : null;
}

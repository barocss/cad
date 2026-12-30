import {
  assertAllowedKvKeys,
  diagnoseStatementIdentifierError,
  eulerXYZToMat3,
  evalAngleExpr,
  evalScalarExpr,
  mat3ToEulerXYZ,
  mulMat3,
  mulMat3Vec3,
  parseColor,
  parseIdent,
  parseKvArgs,
  parseStrictBool,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import type { BodyRecord, GeometryScopeSpec, Mat3, PlacePatternSpec, PlaceStatement, ScopeTransformFrame, SliceEvaluatorContext } from './types.js';

export type MirrorPlane = 'xy' | 'xz' | 'yz';

const PLACE_STRICT_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VALID_PLACE_KEYS: ReadonlySet<string> = new Set([
  'at',
  'rot',
  'color',
  'material',
  'mirror',
  'mirror_keep',
  'pattern',
]);

/**
 * Finds all top-level `as` keyword positions in a `place` argument tail
 * (strictly outside quotes and `()`/`[]`/`{}` brackets, not preceded or followed by `=`).
 */
function findTopLevelAsClauses(raw: string): { start: number; end: number }[] {
  const hits: { start: number; end: number }[] = [];
  let quote: '"' | "'" | null = null;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let lastNonWs = '';
  const len = raw.length;

  for (let i = 0; i < len; i++) {
    const ch = raw[i];
    if (quote !== null) {
      if (ch === '\\' && i + 1 < len) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      lastNonWs = ch;
      continue;
    }
    if (ch === '(') { paren++; lastNonWs = ch; continue; }
    if (ch === ')') { if (paren > 0) paren--; lastNonWs = ch; continue; }
    if (ch === '[') { bracket++; lastNonWs = ch; continue; }
    if (ch === ']') { if (bracket > 0) bracket--; lastNonWs = ch; continue; }
    if (ch === '{') { brace++; lastNonWs = ch; continue; }
    if (ch === '}') { if (brace > 0) brace--; lastNonWs = ch; continue; }
    if (/\s/.test(ch)) continue;

    if (paren === 0 && bracket === 0 && brace === 0) {
      const prevBoundary = i === 0 || /\s/.test(raw[i - 1]);
      if (
        prevBoundary
        && lastNonWs !== '='
        && (ch === 'a' || ch === 'A')
        && (raw[i + 1] === 's' || raw[i + 1] === 'S')
        && (i + 2 === len || /\s/.test(raw[i + 2]))
      ) {
        let j = i + 2;
        while (j < len && /\s/.test(raw[j])) j++;
        if (raw[j] !== '=') {
          hits.push({ start: i, end: i + 2 });
          lastNonWs = raw[i + 1];
          i += 1;
          continue;
        }
      }
    }
    lastNonWs = ch;
  }
  return hits;
}

/**
 * Parses a `place` statement supporting both leading and trailing `as <alias>`:
 * - `place <partOrSubasm> [as <alias>] [key=value ...]`
 * - `place <partOrSubasm> [key=value ...] [as <alias>]`
 */
export function parsePlaceLine(lineNo: number, text: string): PlaceStatement | null {
  if (!/^place\b/i.test(text)) return null;
  const m = text.match(/^place\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?(?:\s+(.*))?$/i);
  if (!m) {
    const idErr = diagnoseStatementIdentifierError(text);
    throw new Error(idErr ?? `Invalid place syntax "${text}" (expected place <partOrSubasm> [as <alias>] ...)`);
  }
  const [, partName, leadingAlias, rawRest] = m;
  let alias = leadingAlias;
  let kvSource = rawRest?.trim() ?? '';

  if (kvSource) {
    const asHits = findTopLevelAsClauses(kvSource);
    if (asHits.length > 0) {
      if (leadingAlias) {
        throw new Error(`Duplicate "as" alias in place (already specified "as ${leadingAlias}")`);
      }
      if (asHits.length > 1) {
        throw new Error('Duplicate "as" alias in place (specify "as <alias>" at most once)');
      }
      const hit = asHits[0];
      const before = kvSource.slice(0, hit.start).trim();
      const after = kvSource.slice(hit.end).trim();
      if (!after) {
        throw new Error('Missing alias identifier after "as" in place (expected place <partOrSubasm> [as <alias>] ...)');
      }
      const afterTokens = after.split(/\s+/);
      if (!PLACE_STRICT_IDENT_RE.test(afterTokens[0])) {
        throw new Error(`Invalid identifier "${afterTokens[0]}" in place (expected [A-Za-z_][A-Za-z0-9_]*)`);
      }
      if (afterTokens.length > 1) {
        throw new Error(
          `Invalid place syntax "${text}" (place "as <alias>" must appear immediately after <partOrSubasm> or at the end of the line)`,
        );
      }
      alias = afterTokens[0];
      kvSource = before;
    }
  }

  const kv = kvSource ? parseKvArgs(kvSource) : {};
  assertAllowedKvKeys(kv, VALID_PLACE_KEYS, 'place');
  const { mirror, mirrorKeep } = parsePlaceMirrorOptions(kv);
  const pattern = parsePlacePatternOpt(kv.pattern);
  return {
    lineNo,
    partName,
    alias,
    atRaw: kv.at,
    rotRaw: kv.rot,
    color: parseColor(kv.color),
    materialName: parseIdent(kv.material),
    ...(mirror ? { mirror, mirrorKeep } : {}),
    ...(pattern ? { pattern } : {}),
  };
}

const MIRROR_SIGNS: Readonly<Record<MirrorPlane, readonly [number, number, number]>> = {
  xy: [1, 1, -1],
  xz: [1, -1, 1],
  yz: [-1, 1, 1],
};

export function parseMirrorPlaneOpt(raw: string | undefined, label: string): MirrorPlane | undefined {
  if (raw === undefined) return undefined;
  const cleaned = (parseIdent(raw) ?? raw.replace(/^["']|["']$/g, '')).trim().toLowerCase();
  if (cleaned === 'xy' || cleaned === 'xz' || cleaned === 'yz') return cleaned;
  throw new Error(`Invalid ${label} "${raw}" (expected xy | xz | yz)`);
}

export function parsePlaceMirrorOptions(
  kv: Record<string, string>,
): { mirror?: MirrorPlane; mirrorKeep?: boolean } {
  const mirror = parseMirrorPlaneOpt(kv.mirror, 'place mirror');
  if (kv.mirror_keep !== undefined) {
    if (!mirror) {
      throw new Error('place mirror_keep requires mirror=xy|xz|yz');
    }
    const mirrorKeep = parseStrictBool(kv.mirror_keep, 'mirror_keep', true);
    return { mirror, mirrorKeep };
  }
  return mirror ? { mirror, mirrorKeep: true } : {};
}

export function parsePlacePatternOpt(raw: string | undefined): PlacePatternSpec | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const m = trimmed.match(/^(linear|circular)\s*\(([\s\S]*)\)$/i);
  if (!m) {
    throw new Error(
      `Invalid place pattern "${raw}" (expected linear(count=<n>, step=[dx,dy,dz]) or circular(count=<n>[, axis=z|x|y][, span=360][, start=0][, center=[cx,cy,cz]]))`,
    );
  }
  const mode = m[1].toLowerCase() as 'linear' | 'circular';
  const body = m[2].trim();
  if (!body) {
    throw new Error(`place pattern=${mode}(...) cannot be empty`);
  }
  // Support comma-separated and/or whitespace-separated key=value pairs inside (...)
  const chunks = splitTopLevelCommas(body);
  const kv: Record<string, string> = {};
  for (const chunk of chunks) {
    const part = chunk.trim();
    if (!part) throw new Error(`Empty argument in place pattern=${raw}`);
    const parsed = parseKvArgs(part);
    for (const [k, v] of Object.entries(parsed)) {
      if (Object.hasOwn(kv, k)) {
        throw new Error(`Duplicate option "${k}" in place pattern=${mode}(...)`);
      }
      kv[k] = v;
    }
  }
  const validKeys =
    mode === 'linear'
      ? new Set(['count', 'step'])
      : new Set(['count', 'axis', 'span', 'angle', 'start', 'center']);
  for (const key of Object.keys(kv)) {
    if (!validKeys.has(key)) {
      throw new Error(`Unknown option "${key}" in place pattern=${mode}(...)`);
    }
  }
  if (kv.count === undefined) {
    throw new Error(`place pattern=${mode}(...) requires count=<n>`);
  }
  if (mode === 'linear' && kv.step === undefined) {
    throw new Error('place pattern=linear(...) requires step=[dx,dy,dz]');
  }
  if (mode === 'circular' && kv.span !== undefined && kv.angle !== undefined) {
    throw new Error('place pattern=circular(...): specify span or angle, not both');
  }
  return { mode, countRaw: kv.count, kv };
}

function mirrorDiagMat3(plane: MirrorPlane): Mat3 {
  const [sx, sy, sz] = MIRROR_SIGNS[plane];
  return [sx, 0, 0, 0, sy, 0, 0, 0, sz];
}

export function reflectVec3(
  v: readonly [number, number, number],
  plane: MirrorPlane,
): [number, number, number] {
  const [sx, sy, sz] = MIRROR_SIGNS[plane];
  return [v[0] * sx, v[1] * sy, v[2] * sz];
}

/**
 * Computes exact conjugated proper rotation `M_P * R * M_P` (`det = +1`) for mirroring
 * a rotated frame across coordinate plane `P in {'xy', 'xz', 'yz'}`.
 */
export function reflectEulerXYZ(
  rotDeg: readonly [number, number, number],
  plane: MirrorPlane,
): [number, number, number] {
  const mp = mirrorDiagMat3(plane);
  const r = eulerXYZToMat3(rotDeg);
  return mat3ToEulerXYZ(mulMat3(mulMat3(mp, r), mp));
}

/**
 * Exact O(3) coordinate-reflection + SE(3) composition obeying Klein-4 closure:
 * `parent(child(X))` reduces uniquely to at most one local coordinate-plane reflection `mirror`
 * followed by a proper SE(3) rigid transform `(rot, at)` with `det(R) = +1`.
 */
export function composeReflectedAffine(
  parentRot: readonly [number, number, number],
  parentAt: readonly [number, number, number],
  parentMirror: MirrorPlane | undefined,
  childRot: readonly [number, number, number],
  childAt: readonly [number, number, number],
  childMirror: MirrorPlane | undefined,
): { rot: [number, number, number]; at: [number, number, number]; mirror?: MirrorPlane } {
  const rParent = eulerXYZToMat3(parentRot);
  const rChild = eulerXYZToMat3(childRot);

  if (!parentMirror) {
    const rot = mat3ToEulerXYZ(mulMat3(rParent, rChild));
    const rotatedAt = mulMat3Vec3(rParent, childAt);
    return {
      rot,
      at: [parentAt[0] + rotatedAt[0], parentAt[1] + rotatedAt[1], parentAt[2] + rotatedAt[2]],
      ...(childMirror ? { mirror: childMirror } : {}),
    };
  }

  const mp = mirrorDiagMat3(parentMirror);
  const reflectedChildAt = mulMat3Vec3(mp, childAt);
  const rotatedAt = mulMat3Vec3(rParent, reflectedChildAt);
  const at: [number, number, number] = [
    parentAt[0] + rotatedAt[0],
    parentAt[1] + rotatedAt[1],
    parentAt[2] + rotatedAt[2],
  ];

  if (!childMirror) {
    const rFinal = mulMat3(rParent, mulMat3(mulMat3(mp, rChild), mp));
    return { rot: mat3ToEulerXYZ(rFinal), at, mirror: parentMirror };
  }

  // Klein-4 product of two coordinate-plane reflections is a proper 180 deg rotation (or I).
  const mq = mirrorDiagMat3(childMirror);
  const rFinal = mulMat3(rParent, mulMat3(mulMat3(mp, rChild), mq));
  return { rot: mat3ToEulerXYZ(rFinal), at };
}

export interface ExpandedPlacePose {
  readonly lineNo: number;
  readonly partName: string;
  readonly instanceId: string;
  readonly at: [number, number, number];
  readonly rot: [number, number, number];
  readonly mirror?: MirrorPlane;
  readonly projectBase?: ScopeTransformFrame;
  readonly color?: string;
  readonly materialName?: string;
}

export function composeScopeProjectFrame(
  parentFrame: ScopeTransformFrame | undefined,
  childRot: readonly [number, number, number],
  childAt: readonly [number, number, number],
  childMirror?: MirrorPlane,
): ScopeTransformFrame | undefined {
  if (!parentFrame) return undefined;
  const c = composeReflectedAffine(
    parentFrame.instanceRot ?? [0, 0, 0],
    parentFrame.instanceAt ?? [0, 0, 0],
    parentFrame.instanceMirror,
    childRot,
    childAt,
    childMirror,
  );
  return {
    instanceAt: c.at,
    instanceRot: c.rot,
    ...(c.mirror ? { instanceMirror: c.mirror } : {}),
  };
}

export function resolveChildProjectFrame(
  parentSubProj: ScopeTransformFrame | undefined,
  composedSub: { rot: [number, number, number]; at: [number, number, number]; mirror?: MirrorPlane },
  child: { rot: [number, number, number]; at: [number, number, number]; mirror?: MirrorPlane; projectBase?: ScopeTransformFrame },
): ScopeTransformFrame | undefined {
  if (!parentSubProj && !child.projectBase) return undefined;
  const p = parentSubProj ?? {
    instanceAt: composedSub.at,
    instanceRot: composedSub.rot,
    ...(composedSub.mirror ? { instanceMirror: composedSub.mirror } : {}),
  };
  const cb = child.projectBase;
  return composeScopeProjectFrame(
    p,
    cb?.instanceRot ?? child.rot,
    cb?.instanceAt ?? child.at,
    cb ? cb.instanceMirror : child.mirror,
  );
}

/**
 * Evaluates a `place` statement's optional `pattern=` and `mirror=` modifiers into concrete
 * poses in the enclosing scope (SE(3) pattern progression followed by exact O(3) reflection).
 */
export function expandPlaceStatement(
  pl: PlaceStatement,
  baseAt: readonly [number, number, number],
  baseRot: readonly [number, number, number],
  env: Readonly<Record<string, number>>,
  unaliasedCounts: Map<string, number>,
  usedInstanceIds: Set<string>,
  maxTotalInstances: number,
): ExpandedPlacePose[] {
  const seedPoses: { idBase: string; at: [number, number, number]; rot: [number, number, number] }[] = [];

  if (!pl.pattern) {
    let instanceId: string;
    if (pl.alias) {
      instanceId = pl.alias;
    } else {
      const n = (unaliasedCounts.get(pl.partName) ?? 0) + 1;
      unaliasedCounts.set(pl.partName, n);
      instanceId = `${pl.partName}_${n}`;
    }
    seedPoses.push({
      idBase: instanceId,
      at: [baseAt[0], baseAt[1], baseAt[2]],
      rot: [baseRot[0], baseRot[1], baseRot[2]],
    });
  } else {
    const pat = pl.pattern;
    const countRaw = evalScalarExpr(pat.countRaw, env, 'place pattern count');
    const count = Math.round(countRaw);
    if (!Number.isFinite(countRaw) || Math.abs(countRaw - count) > 1e-6 || count < 2 || count > 512) {
      throw new Error(`place pattern requires integer count between 2 and 512, got "${pat.countRaw}" (${countRaw})`);
    }
    const mirrorMul = pl.mirror && (pl.mirrorKeep ?? true) ? 2 : 1;
    if (count * mirrorMul > maxTotalInstances) {
      throw new Error(`place pattern exceeds maximum limit of ${maxTotalInstances} placed instances`);
    }

    let axis: 'x' | 'y' | 'z' = 'z';
    let span = 360;
    let start = 0;
    let center: [number, number, number] = [0, 0, 0];
    let step: [number, number, number] = [0, 0, 0];

    if (pat.mode === 'circular') {
      if (pat.kv.axis !== undefined) {
        const a = pat.kv.axis.replace(/^["']|["']$/g, '').trim().toLowerCase();
        if (a !== 'x' && a !== 'y' && a !== 'z') {
          throw new Error(`Invalid place pattern circular axis "${pat.kv.axis}" (expected x | y | z)`);
        }
        axis = a;
      }
      const spanRaw = pat.kv.span ?? pat.kv.angle;
      if (spanRaw !== undefined) {
        span = evalAngleExpr(spanRaw, env, 'place pattern circular span');
        if (!Number.isFinite(span) || Math.abs(span) <= 1e-6 || Math.abs(span) > 360) {
          throw new Error('place pattern circular span must be non-zero and in [-360, 360]');
        }
      }
      if (pat.kv.start !== undefined) {
        start = evalAngleExpr(pat.kv.start, env, 'place pattern circular start');
        if (!Number.isFinite(start)) {
          throw new Error(`Invalid place pattern circular start "${pat.kv.start}"`);
        }
      }
      center = parseVec3(pat.kv.center, env, [0, 0, 0], 'length', 'place pattern circular center');
    } else {
      step = parseVec3(pat.kv.step, env, [0, 0, 0], 'length', 'place pattern linear step');
      if (!step.every((v) => Number.isFinite(v)) || !(Math.hypot(step[0], step[1], step[2]) > 1e-6)) {
        throw new Error('place pattern linear requires finite non-zero step=[dx,dy,dz]');
      }
    }

    const isFullTurn = Math.abs(Math.abs(span) - 360) <= 1e-6;
    const stepDeg = span / (isFullTurn ? count : Math.max(1, count - 1));
    const seedRotMat = eulerXYZToMat3(baseRot);
    const idPrefix = pl.alias ?? pl.partName;
    const baseOffset = pl.alias ? 0 : (unaliasedCounts.get(pl.partName) ?? 0);
    if (!pl.alias) unaliasedCounts.set(pl.partName, baseOffset + count);

    for (let i = 0; i < count; i++) {
      let instAt: [number, number, number];
      let instRot: [number, number, number];
      if (pat.mode === 'circular') {
        const theta = start + i * stepDeg;
        const axisRotDeg: [number, number, number] =
          axis === 'x' ? [theta, 0, 0] : axis === 'y' ? [0, theta, 0] : [0, 0, theta];
        const axisMat = eulerXYZToMat3(axisRotDeg);
        const relAt: [number, number, number] = [
          baseAt[0] - center[0],
          baseAt[1] - center[1],
          baseAt[2] - center[2],
        ];
        const rotRel = mulMat3Vec3(axisMat, relAt);
        instAt = [center[0] + rotRel[0], center[1] + rotRel[1], center[2] + rotRel[2]];
        instRot = mat3ToEulerXYZ(mulMat3(axisMat, seedRotMat));
      } else {
        instAt = [baseAt[0] + i * step[0], baseAt[1] + i * step[1], baseAt[2] + i * step[2]];
        instRot = [baseRot[0], baseRot[1], baseRot[2]];
      }
      seedPoses.push({
        idBase: `${idPrefix}_${baseOffset + i + 1}`,
        at: instAt,
        rot: instRot,
      });
    }
  }

  const out: ExpandedPlacePose[] = [];
  const registerPose = (id: string, at: [number, number, number], rot: [number, number, number], mirror?: MirrorPlane): void => {
    if (usedInstanceIds.has(id)) {
      throw new Error(`Duplicate placement instance ID "${id}"`);
    }
    usedInstanceIds.add(id);
    const primary = out[0];
    const projectBase: ScopeTransformFrame | undefined = primary
      ? {
          instanceAt: primary.at,
          instanceRot: primary.rot,
          ...(primary.mirror ? { instanceMirror: primary.mirror } : {}),
        }
      : undefined;
    out.push({
      lineNo: pl.lineNo,
      partName: pl.partName,
      instanceId: id,
      at,
      rot,
      ...(mirror ? { mirror } : {}),
      ...(projectBase ? { projectBase } : {}),
      color: pl.color,
      materialName: pl.materialName,
    });
  };

  for (const seed of seedPoses) {
    if (!pl.mirror) {
      registerPose(seed.idBase, seed.at, seed.rot);
    } else if (pl.mirrorKeep === false) {
      registerPose(
        seed.idBase,
        reflectVec3(seed.at, pl.mirror),
        reflectEulerXYZ(seed.rot, pl.mirror),
        pl.mirror,
      );
    } else {
      registerPose(seed.idBase, seed.at, seed.rot);
      registerPose(
        `${seed.idBase}_mirror`,
        reflectVec3(seed.at, pl.mirror),
        reflectEulerXYZ(seed.rot, pl.mirror),
        pl.mirror,
      );
    }
  }
  return out;
}

/**
 * Emits a body into `emittedBodies`, applying `scope.instanceMirror` per-member for multi-body
 * nodes (e.g. frames / separate patterns) so `@barocss/cad-model` never collapses 2+ mirrored
 * solids into duplicate `negative`/`positive` output keys.
 */
export function emitScopedBodyWithMirror(
  fullName: string,
  rec: BodyRecord,
  scope: GeometryScopeSpec,
  sliceCtx: SliceEvaluatorContext,
  emittedBodies: Map<string, BodyRecord>,
): void {
  const hasInstRot = Boolean(
    scope.instanceRot && (Math.abs(scope.instanceRot[0]) > 1e-9 || Math.abs(scope.instanceRot[1]) > 1e-9 || Math.abs(scope.instanceRot[2]) > 1e-9),
  );
  if (scope.instanceMirror && rec.partCount && rec.partCount > 1 && !rec.instanceTransformed) {
    for (let k = 0; k < rec.partCount; k++) {
      const mIdx = sliceCtx.pushNode({
        kind: 'mirror',
        parent: { node: rec.nodeIdx, side: `part${k}` as const },
        plane: scope.instanceMirror,
        keep: false,
      });
      const finalIdx = sliceCtx.applyTransforms(mIdx, scope.instanceRot, scope.instanceAt, 'solid');
      emittedBodies.set(`${fullName}_${k + 1}`, {
        nodeIdx: finalIdx,
        rootIdx: rec.rootIdx,
        side: 'solid',
        color: rec.color,
        material: rec.material,
        ...(hasInstRot && scope.instanceRot ? { emittedRot: scope.instanceRot } : {}),
        emittedMirror: scope.instanceMirror,
      });
    }
    return;
  }
  const srcIdx = scope.instanceMirror
    ? sliceCtx.pushNode({
        kind: 'mirror',
        parent: { node: rec.nodeIdx, side: rec.side ?? 'solid' },
        plane: scope.instanceMirror,
        keep: false,
      })
    : rec.nodeIdx;
  const srcSide = scope.instanceMirror ? 'solid' : (rec.side ?? 'solid');
  const finalIdx = rec.instanceTransformed
    ? srcIdx
    : sliceCtx.applyTransforms(srcIdx, scope.instanceRot, scope.instanceAt, srcSide);
  const emittedSide = finalIdx !== rec.nodeIdx ? 'solid' : rec.side;
  const remappedDecalOf = rec.decalOf
    ? (scope.prefix && !rec.decalOf.startsWith(`${scope.prefix}.`)
        ? `${scope.prefix}.${rec.decalOf.includes('.') ? rec.decalOf.slice(rec.decalOf.lastIndexOf('.') + 1) : rec.decalOf}`
        : rec.decalOf)
    : undefined;
  const hostEmitted = remappedDecalOf ? emittedBodies.get(remappedDecalOf) : undefined;
  const decalTargetNodeIdx = hostEmitted ? hostEmitted.nodeIdx : rec.decalTargetNodeIdx;
  const decalScaleTicks = !scope.instanceMirror && rec.decalScaleTicks
    ? (hasInstRot && rec.decalScaleTicks.face === 'planar'
        ? undefined
        : hasInstRot && rec.decalScaleTicks.axis
          ? { ...rec.decalScaleTicks, axis: undefined }
          : rec.decalScaleTicks)
    : undefined;
  const decalText = !scope.instanceMirror && !hasInstRot ? rec.decalText : undefined;
  emittedBodies.set(fullName, {
    nodeIdx: finalIdx,
    rootIdx: rec.rootIdx,
    ...(emittedSide ? { side: emittedSide } : {}),
    color: rec.color,
    material: rec.material,
    ...(!scope.instanceMirror && rec.faceColors ? { faceColors: { ...rec.faceColors } } : {}),
    ...(!scope.instanceMirror && rec.faceMaterials ? { faceMaterials: { ...rec.faceMaterials } } : {}),
    ...(rec.partCount ? { partCount: rec.partCount } : {}),
    ...(remappedDecalOf ? { decalOf: remappedDecalOf } : {}),
    ...(decalTargetNodeIdx !== undefined ? { decalTargetNodeIdx } : {}),
    ...(decalScaleTicks ? { decalScaleTicks } : {}),
    ...(decalText ? { decalText } : {}),
    ...(hasInstRot && scope.instanceRot ? { emittedRot: scope.instanceRot } : {}),
    ...(scope.instanceMirror ? { emittedMirror: scope.instanceMirror } : {}),
  });
}

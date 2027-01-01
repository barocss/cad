import { splitTargetAndAlias } from './builderSharedHelpers.js';
import { type ModelNode, type Side, type SweepCurvePath } from '@barocss/cad-model/doc';
import { signaturesOf, toSig, type Sig } from '@barocss/cad-model/engine';
import {
  assertAllowedKvKeys, dot3, evalLengthExpr, parseColor, parseIdent, parseKvArgs,
  parseQuotedString, parseStrictBool, parseVec3, splitTopLevelCommas,
} from './parseHelpers.js';
import { resolvePersistentFaceToken } from './edgeKeyMatching.js';
import { formatFaceNotFoundHint, resolveSemanticCurvedOrFilletFaces } from './semanticRefHelpers.js';
import { evaluateFaceSelectorDsl, isFaceSelectorDsl } from './selectorDsl.js';
import { parseCurveSpec3D } from './sculptingHelpers.js';
import { SHELL_OPEN_DIRS, type BodyRecord, type PlaneRecord, type SketchRecord, type SliceBody, type SliceEvaluatorContext } from './types.js';

const VALID_SPLIT_KEYS: ReadonlySet<string> = new Set(['plane', 'axis', 'normal', 'at', 'tool', 'gap', 'keep', 'as']);
const VALID_OFFSET_FACE_KEYS: ReadonlySet<string> = new Set(['face', 'd', 'distance', 'as']);
const VALID_DELETE_FACE_KEYS: ReadonlySet<string> = new Set(['face', 'faces', 'generalized', 'expand_coaxial', 'as']);
const VALID_SPLIT_FACE_KEYS: ReadonlySet<string> = new Set(['face', 'pull', 'curve', 'curves', 'dir', 'names', 'as']);
const VALID_PAINT_FACE_KEYS: ReadonlySet<string> = new Set(['face', 'faces', 'side', 'color', 'material']);

function expandHex6(raw: string, label: string): string {
  const parsed = parseColor(raw);
  if (!parsed) throw new Error(`Invalid ${label} "${raw}" (expected "#rrggbb" hex color)`);
  if (/^#[0-9a-f]{6}$/i.test(parsed)) return parsed.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(parsed)) {
    const [, r, g, b] = parsed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  throw new Error(`Invalid ${label} "${raw}" (expected "#rrggbb" hex color)`);
}

function resolveSideNormalFilter(raw: string): { axis: 0 | 1 | 2; sign: 1 | -1 } {
  const s = unquote(raw).toLowerCase();
  switch (s) {
    case '+x': return { axis: 0, sign: 1 };
    case '-x': return { axis: 0, sign: -1 };
    case '+y': return { axis: 1, sign: 1 };
    case '-y': return { axis: 1, sign: -1 };
    case '+z': return { axis: 2, sign: 1 };
    case '-z': return { axis: 2, sign: -1 };
    default: throw new Error(`Invalid paint_face side "${raw}" (expected +x | -x | +y | -y | +z | -z)`);
  }
}

function findDisplayFace(body: SliceBody, rawToken: string, targetId: string, construct: string) {
  const name = resolveFaceNameOnBody(body, rawToken, targetId, construct);
  return body.mesh.faces.find((f) => f.name === name);
}

function expandNativeFaceTargets(body: SliceBody, rawToken: string, targetId: string, construct: string): string[] {
  const cleaned = unquote(rawToken);
  const df = findDisplayFace(body, rawToken, targetId, construct);
  if (!df?.name) throw new Error(`${construct} could not find face "${rawToken}" on "${targetId}"`);
  if (/#\d+$/.test(cleaned) && df.nativeFaces?.length) {
    const reqSuffix = cleaned.replace(/^n\d+\./, '');
    const exactNative = df.nativeFaces.find(
      (nf) => nf.name === cleaned || nf.name?.replace(/^n\d+\./, '') === reqSuffix,
    );
    if (exactNative?.name) return [exactNative.name];
  }
  if (/#\d+$/.test(cleaned) && (!df.nativeFaces || df.nativeFaces.length === 0)) {
    const baseOfDf = df.name.replace(/\bn\d+\./g, '').replace(/#\d+$/, '');
    const baseOfCleaned = cleaned.replace(/\bn\d+\./g, '').replace(/#\d+$/, '');
    if (baseOfDf === baseOfCleaned) {
      const prefixMatch = df.name.match(/^(n\d+\.)/);
      const suffix = cleaned.replace(/\bn\d+\./g, '');
      return [prefixMatch ? `${prefixMatch[1]}${suffix}` : cleaned];
    }
  }
  if (df.nativeFaces?.length) {
    const names = df.nativeFaces.map((nf) => nf.name).filter((n) => Boolean(n) && !n.includes('+'));
    if (names.length > 0) return names;
  }
  return [df.name];
}

function emitSplitFace(
  rawHeader: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>,
  failedSketches: ReadonlySet<string>,
): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, 'split_face');
  const targetRec = localBodies.get(targetId);
  if (!targetRec || targetRec.consumed) throw new Error(`Unknown body "${targetId}" in split_face`);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_SPLIT_FACE_KEYS, 'split_face');
  const outId = resolveAlias(kv, trailingAlias, targetId, 'split_face', localBodies);
  const hasPull = kv.pull !== undefined;
  const hasCurve = kv.curve !== undefined;
  const hasCurves = kv.curves !== undefined;
  if ([hasPull, hasCurve, hasCurves].filter(Boolean).length !== 1) {
    throw new Error('split_face requires exactly one of pull=[dx,dy,dz], curve=<sketchId>, or curves=[...]');
  }
  if (kv.dir !== undefined && !hasCurve) {
    throw new Error('split_face dir= is only valid with curve=<sketchId>');
  }
  if (!kv.face) throw new Error('split_face requires face=<name|top|...|all>');
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
  if (!slice.ok) throw new Error(`split_face cannot inspect target "${targetId}": ${slice.errorMessage}`);

  const faceTok = unquote(kv.face);
  const isAll = faceTok.toLowerCase() === 'all';
  let targetFaces: string[];
  if (isAll) {
    if (!hasPull && !hasCurve) {
      throw new Error('split_face face=all is only supported with pull=[dx,dy,dz] or curve=<sketchId|[[...]]> dir=[dx,dy,dz]');
    }
    if (hasCurve && kv.dir === undefined) {
      throw new Error('split_face face=all curve=... requires explicit dir=[dx,dy,dz]');
    }
    const candidates = slice.body.mesh.faces.filter((f) => (
      Boolean(f.name) && !f.name!.includes('+') && (hasCurve || f.kind === 'curved')
    ));
    const expanded: string[] = [];
    for (const f of candidates) {
      if (f.nativeFaces?.length) {
        for (const nf of f.nativeFaces) {
          if (nf.name && !nf.name.includes('+') && !expanded.includes(nf.name)) expanded.push(nf.name);
        }
      } else if (f.name && !expanded.includes(f.name)) {
        expanded.push(f.name);
      }
    }
    if (expanded.length === 0) {
      throw new Error(`split_face face=all found no ${hasCurve ? 'eligible' : 'curved'} faces on "${targetId}"`);
    }
    targetFaces = expanded;
  } else if (isFaceSelectorDsl(faceTok)) {
    targetFaces = evaluateFaceSelectorDsl(slice.body.mesh, faceTok, targetId, 'split_face');
  } else if (faceTok.toLowerCase() === 'fillet') {
    const sem = resolveSemanticCurvedOrFilletFaces(slice.body, faceTok, targetId, 'split_face', { allowMultiple: true });
    targetFaces = sem.matched ? sem.names : expandNativeFaceTargets(slice.body, faceTok, targetId, 'split_face');
  } else {
    targetFaces = expandNativeFaceTargets(slice.body, faceTok, targetId, 'split_face');
  }

  let names: string[] | undefined;
  if (kv.names !== undefined) {
    const trimmed = kv.names.trim();
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
      throw new Error(`split_face names must be a bracketed list [a, b], got "${kv.names}"`);
    }
    names = splitTopLevelCommas(trimmed.slice(1, -1)).map((s) => unquote(s)).filter(Boolean);
    if (names.length === 0) throw new Error('split_face names list must not be empty');
    if (targetFaces.length > 1) {
      throw new Error('split_face names= requires a single target sub-face (omit names= when splitting multiple sub-faces)');
    }
  }

  let pullVec: [number, number, number] | undefined;
  let explicitCurves: SweepCurvePath[] | undefined;
  let projCurves: SweepCurvePath[] | undefined;
  let projDir: [number, number, number] | undefined;

  if (hasPull) {
    const rawPull = parseVec3(kv.pull, env, [0, 0, 0], 'scalar', 'split_face pull');
    const len = Math.hypot(rawPull[0], rawPull[1], rawPull[2]);
    if (!Number.isFinite(len) || len <= 1e-9) {
      throw new Error('split_face pull must be a finite non-zero 3D vector');
    }
    pullVec = [rawPull[0] / len, rawPull[1] / len, rawPull[2] / len];
  } else if (hasCurve) {
    const parsed = parseCurveSpec3D(kv.curve, env, sketches, failedSketches, 'split_face curve');
    if (parsed === 'skip') return;
    projCurves = [parsed];
    if (kv.dir !== undefined) {
      const rawDir = parseVec3(kv.dir, env, [0, 0, 0], 'scalar', 'split_face dir');
      const dLen = Math.hypot(rawDir[0], rawDir[1], rawDir[2]);
      if (!Number.isFinite(dLen) || dLen <= 1e-9) {
        throw new Error('split_face dir must be a finite non-zero 3D vector');
      }
      projDir = [rawDir[0] / dLen, rawDir[1] / dLen, rawDir[2] / dLen];
    } else {
      const df = findDisplayFace(slice.body, isFaceSelectorDsl(faceTok) ? targetFaces[0] : faceTok, targetId, 'split_face');
      const fn = df?.normal;
      projDir = fn && Math.hypot(fn[0], fn[1], fn[2]) > 1e-6
        ? [-fn[0], -fn[1], -fn[2]]
        : [0, 0, -1];
    }
  } else {
    const trimmed = kv.curves.trim();
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
      throw new Error(`split_face curves must be a bracketed list [...], got "${kv.curves}"`);
    }
    const items = splitTopLevelCommas(trimmed.slice(1, -1)).map((s) => s.trim()).filter(Boolean);
    if (items.length === 0 || items.length > 64) {
      throw new Error(`split_face curves requires 1 to 64 curves (got ${items.length})`);
    }
    explicitCurves = [];
    for (let idx = 0; idx < items.length; idx++) {
      const parsed = parseCurveSpec3D(items[idx], env, sketches, failedSketches, `split_face curves[${idx}]`);
      if (parsed === 'skip') return;
      explicitCurves.push(parsed);
    }
  }

  const takenFaceNames = new Set<string>();
  for (const f of slice.body.mesh.faces) {
    if (f.name) takenFaceNames.add(f.name);
    if (f.nativeFaces?.length) {
      for (const nf of f.nativeFaces) {
        if (nf.name) takenFaceNames.add(nf.name);
      }
    }
  }
  const makeAutoSplitNames = (fName: string, count: number): string[] => {
    const base = fName.replace(/#/g, '_');
    const pool = count === 2 ? ['a', 'b'] : Array.from({ length: count }, (_, idx) => `p${idx + 1}`);
    const out: string[] = [];
    for (let idx = 0; idx < count; idx++) {
      let attempt = 0;
      while (true) {
        const suffix = attempt === 0 ? pool[idx] : `${pool[idx]}_${attempt}`;
        const cand = `${base}_${suffix}`;
        if (!takenFaceNames.has(cand) && !out.includes(cand)) {
          out.push(cand);
          break;
        }
        attempt++;
      }
    }
    return out;
  };

  let curIdx = targetRec.nodeIdx;
  let curSide: Side = targetRec.side ?? 'solid';
  let splitApplied = 0;
  let lastErr = '';
  const runSingleSplitFace = (fName: string, allowAutoSubExpand: boolean): boolean => {
    let curveNodeIdx: number | undefined;
    const discardUnusedProjNode = (): void => {
      if (curveNodeIdx !== undefined && curveNodeIdx === ctx.nodes.length - 1) {
        ctx.nodes.pop();
        curveNodeIdx = undefined;
      }
    };
    if (projCurves && projDir) {
      const projNode: ModelNode = {
        kind: 'project-curve',
        parent: { node: curIdx, side: curSide },
        faces: [fName],
        curves: projCurves,
        mode: 'along-direction',
        direction: projDir,
      };
      const projProbe = ctx.tryExtraNodeSlice(projNode);
      if (!projProbe.ok) {
        if (isAll) {
          lastErr = projProbe.errorMessage;
          return false;
        }
        throw new Error(`split_face curve projection failed on "${targetId}" (${fName}): ${projProbe.errorMessage}`);
      }
      curveNodeIdx = ctx.pushNode(projNode);
    }
    let pieceNames = names ?? makeAutoSplitNames(fName, 2);
    let node: ModelNode = {
      kind: 'split-face',
      parent: { node: curIdx, side: curSide },
      face: fName,
      ...(pullVec ? { pull: pullVec } : {}),
      ...(curveNodeIdx !== undefined ? { curveNode: curveNodeIdx } : {}),
      ...(explicitCurves ? { curves: explicitCurves } : {}),
      names: pieceNames,
    };
    let probe = ctx.tryExtraNodeSlice(node);
    if (!probe.ok && !names && allowAutoSubExpand && (pullVec || (isAll && hasCurve))) {
      const ambig = probe.errorMessage.match(/\[AMBIGUOUS\]\s+\S+\s+names\s+\d+\s+faces\s*\(([^)]+)\)/i);
      if (ambig) {
        discardUnusedProjNode();
        const subFaces = ambig[1].split(',').map((s) => s.trim()).filter(Boolean);
        if (subFaces.length > 1) {
          let subApplied = 0;
          for (const subFace of subFaces) {
            if (runSingleSplitFace(subFace, false)) subApplied++;
          }
          if (subApplied > 0) return true;
          if (isAll) return false;
          throw new Error(`split_face failed on "${targetId}" (${fName})${lastErr ? `: ${lastErr}` : ''}`);
        }
      }
    }
    if (!probe.ok && !names) {
      const countMatch = probe.errorMessage.match(/give\s+(\d+)\s+distinct\s+names/i);
      if (countMatch) {
        const needed = Number(countMatch[1]);
        if (Number.isInteger(needed) && needed >= 2) {
          pieceNames = makeAutoSplitNames(fName, needed);
          node = { ...node, names: pieceNames };
          probe = ctx.tryExtraNodeSlice(node);
        }
      }
    }
    if (!probe.ok) {
      if ((isAll || !allowAutoSubExpand) && /NO_ISOCLINE|ON_BOUNDARY|NO_SPLIT|OFF_FACE|NO_INTERSECTION/i.test(probe.errorMessage)) {
        discardUnusedProjNode();
        lastErr = probe.errorMessage;
        return false;
      }
      discardUnusedProjNode();
      throw new Error(`split_face failed on "${targetId}" (${fName}): ${probe.errorMessage}`);
    }
    for (const nm of pieceNames) takenFaceNames.add(nm);
    curIdx = ctx.pushNode(node);
    curSide = 'solid';
    splitApplied++;
    return true;
  };

  for (const fName of targetFaces) {
    runSingleSplitFace(fName, true);
  }
  if (splitApplied === 0) {
    throw new Error(`split_face face=all did not split any face on "${targetId}"${lastErr ? `: ${lastErr}` : ''}`);
  }
  if (outId === targetId) {
    targetRec.nodeIdx = curIdx;
    targetRec.side = curSide;
    targetRec.loftMeta = undefined;
  } else {
    targetRec.consumed = true;
    localBodies.set(outId, { nodeIdx: curIdx, rootIdx: curIdx, consumed: false, color: targetRec.color, material: targetRec.material });
  }
}

function emitPaintFace(
  rawHeader: string,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  const m = rawHeader.match(/^([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/);
  if (!m) throw new Error('paint_face requires syntax: paint_face <targetId> face=<name|dir|all|curved> {color="#rrggbb"|material=<matName>} [side=+x|-x|+y|-y|+z|-z]');
  const [, targetId, rest] = m;
  const targetRec = localBodies.get(targetId);
  if (!targetRec || (targetRec.consumed && !targetRec.splitGroup)) {
    throw new Error(`Unknown body "${targetId}" in paint_face`);
  }
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_PAINT_FACE_KEYS, 'paint_face');
  const hasFace = kv.face !== undefined;
  const hasFaces = kv.faces !== undefined;
  if (hasFace === hasFaces) {
    throw new Error('paint_face requires exactly one of face=<name|dir|all|curved> or faces=[...]');
  }
  const hasColor = kv.color !== undefined;
  const hasMaterial = kv.material !== undefined;
  if (hasColor === hasMaterial) {
    throw new Error('paint_face requires exactly one of color="#rrggbb" or material=<matName>');
  }
  let hexColor: string;
  let matName: string | undefined;
  if (hasMaterial) {
    matName = parseIdent(kv.material);
    if (!matName) throw new Error(`Invalid material identifier "${kv.material}" in paint_face`);
    const mat = ctx.materialsMap.get(matName);
    if (!mat) throw new Error(`Unknown material "${matName}" in paint_face`);
    hexColor = expandHex6(mat.base, `material "${matName}" base color`);
  } else {
    hexColor = expandHex6(kv.color, 'paint_face color');
  }
  const sideFilter = kv.side !== undefined ? resolveSideNormalFilter(kv.side) : undefined;

  const paintTargets: { id: string; rec: BodyRecord; effectiveSideFilter: typeof sideFilter }[] = [];
  if (targetRec.splitGroup) {
    const grp = targetRec.splitGroup;
    const posRec = localBodies.get(grp.posId);
    const negRec = localBodies.get(grp.negId);
    const faceLowerRaw = hasFace ? unquote(kv.face).toLowerCase() : '';
    const keepSideFilter = faceLowerRaw === 'all' || faceLowerRaw === 'curved' ? sideFilter : undefined;
    if (sideFilter) {
      const sideVec: [number, number, number] = [0, 0, 0];
      sideVec[sideFilter.axis] = sideFilter.sign;
      const proj = sideVec[0] * grp.normal[0] + sideVec[1] * grp.normal[1] + sideVec[2] * grp.normal[2];
      if (proj > 1e-4) {
        if (posRec && !posRec.consumed) paintTargets.push({ id: grp.posId, rec: posRec, effectiveSideFilter: keepSideFilter });
      } else if (proj < -1e-4) {
        if (negRec && !negRec.consumed) paintTargets.push({ id: grp.negId, rec: negRec, effectiveSideFilter: keepSideFilter });
      } else {
        if (posRec && !posRec.consumed) paintTargets.push({ id: grp.posId, rec: posRec, effectiveSideFilter: sideFilter });
        if (negRec && !negRec.consumed) paintTargets.push({ id: grp.negId, rec: negRec, effectiveSideFilter: sideFilter });
      }
    } else {
      if (posRec && !posRec.consumed) paintTargets.push({ id: grp.posId, rec: posRec, effectiveSideFilter: undefined });
      if (negRec && !negRec.consumed) paintTargets.push({ id: grp.negId, rec: negRec, effectiveSideFilter: undefined });
    }
    if (paintTargets.length === 0) {
      throw new Error(`Unknown body "${targetId}" in paint_face (split keep=both halves already consumed; candidates: ${grp.posId}, ${grp.negId})`);
    }
  } else {
    paintTargets.push({ id: targetId, rec: targetRec, effectiveSideFilter: sideFilter });
  }

  for (const pt of paintTargets) {
    const slice = ctx.evaluateTargetSlice(pt.rec.nodeIdx, pt.rec.side);
    if (!slice.ok) throw new Error(`paint_face cannot inspect target "${pt.id}": ${slice.errorMessage}`);
    const chosen: string[] = [];
    const pushUnique = (name: string): void => {
      if (!chosen.includes(name)) chosen.push(name);
    };
    if (hasFace) {
      const faceTok = unquote(kv.face);
      const faceLower = faceTok.toLowerCase();
      if (faceLower === 'all' || faceLower === 'curved') {
        const onlyCurved = faceLower === 'curved';
        const candidates: Array<{ name: string; normal?: readonly [number, number, number]; centroid?: readonly [number, number, number] }> = [];
        for (const f of slice.body.mesh.faces) {
          if (!f.name) continue;
          if (onlyCurved && f.kind !== 'curved') continue;
          if (f.nativeFaces?.length) {
            for (const nf of f.nativeFaces) {
              if (!nf.name) continue;
              if (onlyCurved && nf.kind !== 'curved') continue;
              candidates.push({ name: nf.name, normal: nf.normal, centroid: nf.centroid });
            }
          } else {
            candidates.push({ name: f.name, normal: f.normal, centroid: f.centroid });
          }
        }
        const sf = pt.effectiveSideFilter;
        if (!sf) {
          for (const c of candidates) pushUnique(c.name);
        } else {
          for (const c of candidates) {
            if (c.normal && c.normal[sf.axis] * sf.sign > 1e-4) {
              pushUnique(c.name);
            }
          }
          // When painting curved faces with side=+/-axis where either no face normal points strictly toward
          // that side (e.g. an upright cylinder split along z) OR every curved face tilts the same way
          // (e.g. a tapered cone split horizontally along z where all 4 halves have n.z > 0), partition by centroid.
          if (onlyCurved && candidates.length >= 2 && (chosen.length === 0 || chosen.length === candidates.length)) {
            let minC = Infinity;
            let maxC = -Infinity;
            for (const c of candidates) {
              if (!c.centroid) continue;
              const v = c.centroid[sf.axis];
              if (v < minC) minC = v;
              if (v > maxC) maxC = v;
            }
            if (Number.isFinite(minC) && Number.isFinite(maxC) && maxC - minC > 1e-4) {
              chosen.length = 0;
              const midC = 0.5 * (minC + maxC);
              for (const c of candidates) {
                if (c.centroid && (c.centroid[sf.axis] - midC) * sf.sign > 1e-6) {
                  pushUnique(c.name);
                }
              }
            }
          }
        }
      } else if (isFaceSelectorDsl(faceTok)) {
        const resolved = evaluateFaceSelectorDsl(slice.body.mesh, faceTok, pt.id, 'paint_face');
        for (const name of resolved) pushUnique(name);
      } else if (faceLower === 'fillet') {
        const sem = resolveSemanticCurvedOrFilletFaces(slice.body, faceTok, pt.id, 'paint_face', { allowMultiple: true });
        const resolved = sem.matched ? sem.names : expandNativeFaceTargets(slice.body, faceTok, pt.id, 'paint_face');
        for (const name of resolved) pushUnique(name);
      } else {
        const resolved = expandNativeFaceTargets(slice.body, faceTok, pt.id, 'paint_face');
        for (const name of resolved) pushUnique(name);
      }
    } else {
      const trimmed = kv.faces.trim();
      if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
        throw new Error(`paint_face faces must be a bracketed list [...], got "${kv.faces}"`);
      }
      const items = splitTopLevelCommas(trimmed.slice(1, -1)).map((s) => s.trim()).filter(Boolean);
      if (items.length === 0) throw new Error('paint_face faces list must not be empty');
      for (const item of items) {
        const itemTok = unquote(item);
        const resolved = isFaceSelectorDsl(itemTok)
          ? evaluateFaceSelectorDsl(slice.body.mesh, itemTok, pt.id, 'paint_face')
          : itemTok.toLowerCase() === 'fillet'
            ? (() => {
                const sem = resolveSemanticCurvedOrFilletFaces(slice.body, itemTok, pt.id, 'paint_face', { allowMultiple: true });
                return sem.matched ? sem.names : expandNativeFaceTargets(slice.body, item, pt.id, 'paint_face');
              })()
            : expandNativeFaceTargets(slice.body, item, pt.id, 'paint_face');
        for (const name of resolved) pushUnique(name);
      }
    }
    if (chosen.length === 0) {
      throw new Error(`paint_face matched 0 faces on "${pt.id}"`);
    }
    const faceColors = { ...(pt.rec.faceColors ?? {}) };
    const faceMaterials = { ...(pt.rec.faceMaterials ?? {}) };
    for (const name of chosen) {
      faceColors[name] = hexColor;
      if (matName) faceMaterials[name] = matName;
      else delete faceMaterials[name];
    }
    pt.rec.faceColors = faceColors;
    if (Object.keys(faceMaterials).length > 0) pt.rec.faceMaterials = faceMaterials;
    else pt.rec.faceMaterials = undefined;
  }
}

export function unquote(raw: string): string {
  return (parseQuotedString(raw) ?? raw).trim();
}

export { splitTargetAndAlias };

export function resolveAlias(
  kv: Record<string, string>,
  trailingAlias: string,
  targetId: string,
  construct: string,
  localBodies: ReadonlyMap<string, BodyRecord>,
): string {
  if (kv.as !== undefined && trailingAlias !== targetId) {
    throw new Error(`Specify ${construct} alias either with trailing "as <id>" or "as=<id>", not both`);
  }
  const outId = kv.as !== undefined ? unquote(kv.as) : trailingAlias;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(outId)) {
    throw new Error(`Invalid ${construct} alias identifier "${outId}"`);
  }
  if (outId !== targetId && localBodies.has(outId)) {
    throw new Error(`Duplicate body identifier "${outId}" in the same scope`);
  }
  return outId;
}

export function resolveFaceNameOnBody(body: SliceBody, rawToken: string, targetId: string, construct: string): string {
  const cleaned = unquote(rawToken);
  const lower = cleaned.toLowerCase();
  const dirVec = SHELL_OPEN_DIRS[lower];
  if (dirVec) {
    let bestName: string | undefined;
    let bestProj = -Infinity;
    for (const f of body.mesh.faces) {
      if (!f.name || !f.normal || !f.centroid) continue;
      if (dot3(f.normal, dirVec) > 0.85) {
        const proj = dot3(f.centroid, dirVec);
        if (proj > bestProj) {
          bestProj = proj;
          bestName = f.name;
        }
      }
    }
    if (!bestName) {
      const hint = formatFaceNotFoundHint(body, undefined, lower);
      if (hint) throw new Error(`${construct} could not find face "${lower}" on "${targetId}"${hint}`);
      throw new Error(`${construct} could not find a "${lower}" face on "${targetId}"`);
    }
    return bestName;
  }
  const semanticCurved = resolveSemanticCurvedOrFilletFaces(body, cleaned, targetId, construct);
  if (semanticCurved.matched) return semanticCurved.names[0];
  const reqSuffix = cleaned.replace(/\bn\d+\./g, '');
  if (/#\d+$/.test(cleaned)) {
    const nativeOwner = body.mesh.faces.find((f) => f.nativeFaces?.some(
      (nf) => nf.name === cleaned || nf.name?.replace(/\bn\d+\./g, '') === reqSuffix,
    ));
    if (nativeOwner?.name) return nativeOwner.name;
  }
  const availableFaces = body.mesh.faces.map((f) => f.name).filter((n): n is string => Boolean(n));
  const faceRes = resolvePersistentFaceToken(cleaned, availableFaces);
  if (faceRes.match) return faceRes.match;
  throw new Error(`${construct} could not find face "${cleaned}" on "${targetId}"${formatFaceNotFoundHint(body, faceRes, cleaned)}`);
}

export function buildFaceSigMap(body: SliceBody, faceNames: readonly string[]): Record<string, Sig> {
  const { faces: sigMap } = signaturesOf(body, 'individual');
  const out: Record<string, Sig> = {};
  for (const name of faceNames) {
    const sig = sigMap.get(name) ?? sigMap.get(name.replace(/#\d+$/, ''));
    if (sig) {
      out[name] = toSig(sig);
    }
  }
  return out;
}

function emitSplit(
  rawHeader: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  planes: ReadonlyMap<string, PlaneRecord> = new Map(),
): void {
  let tupleAlias: [string, string] | undefined;
  let effectiveHeader = rawHeader;
  const tupleMatch = rawHeader.match(/\bas\s*\[\s*([A-Za-z_][A-Za-z0-9_]*)\s*,\s*([A-Za-z_][A-Za-z0-9_]*)\s*\]\s*$/i);
  if (tupleMatch && tupleMatch.index !== undefined) {
    tupleAlias = [tupleMatch[1], tupleMatch[2]];
    effectiveHeader = rawHeader.slice(0, tupleMatch.index).trim();
  }
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(effectiveHeader, 'split');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_SPLIT_KEYS, 'split');
  const targetRec = localBodies.get(targetId);
  if (!targetRec || targetRec.consumed) {
    const grp = targetRec?.splitGroup;
    if (grp) {
      throw new Error(`Unknown body "${targetId}" in split (split keep=both created halves: ${grp.posId}, ${grp.negId}; candidates: ${grp.posId}, ${grp.negId})`);
    }
    throw new Error(`Unknown body "${targetId}" in split`);
  }
  if (kv.tool !== undefined) {
    if (kv.plane !== undefined || kv.axis !== undefined || kv.normal !== undefined || kv.at !== undefined) {
      throw new Error('split cannot combine tool= with plane=/axis=/normal=/at=');
    }
    const toolId = parseIdent(kv.tool);
    if (!toolId) throw new Error(`Invalid split tool "${kv.tool}" (expected cutter body identifier)`);
    const toolRec = localBodies.get(toolId);
    if (!toolRec || toolRec.consumed) {
      throw new Error(`Unknown cutter body "${toolId}" in split tool=`);
    }
    if (toolId === targetId || (toolRec.nodeIdx === targetRec.nodeIdx && (toolRec.side ?? 'solid') === (targetRec.side ?? 'solid'))) {
      throw new Error(`Cannot split body "${targetId}" with itself`);
    }
    const keepRaw = kv.keep !== undefined ? unquote(kv.keep).toLowerCase() : 'both';
    if (keepRaw !== 'both' && keepRaw !== 'inside' && keepRaw !== 'outside') {
      throw new Error(`Invalid split tool keep "${keepRaw}" (expected both | inside | outside)`);
    }
    if (tupleAlias && keepRaw !== 'both') {
      throw new Error(`split with keep=${keepRaw} expects a single alias "as <id>", not a 2-tuple`);
    }
    const gap = kv.gap !== undefined ? evalLengthExpr(kv.gap, env, 'split gap') : 0;
    if (!Number.isFinite(gap) || gap < 0) {
      throw new Error(`Invalid split gap "${kv.gap}" (expected finite number >= 0)`);
    }
    if (gap > 0 && keepRaw !== 'both') {
      throw new Error('split gap= requires keep=both');
    }
    const outId = tupleAlias ? targetId : resolveAlias(kv, trailingAlias, targetId, 'split', localBodies);
    const targetRef = { node: targetRec.nodeIdx, side: targetRec.side ?? ('solid' as Side) };
    const toolRef = { node: toolRec.nodeIdx, side: toolRec.side ?? ('solid' as Side) };
    let partingDir: [number, number, number] = [0, 0, 1];
    let inNode: ModelNode = { kind: 'intersect', left: targetRef, right: toolRef };
    let outNode: ModelNode = { kind: 'difference', parent: targetRef, tool: toolRef };
    let baseInNode: ModelNode | undefined;
    let baseOutNode: ModelNode | undefined;
    if (gap > 1e-6) {
      const pIn = ctx.tryExtraNodeSlice(inNode);
      const pOut = ctx.tryExtraNodeSlice(outNode);
      if (!pIn.ok) throw new Error(`split failed on "${targetId}" (inside): ${pIn.errorMessage}`);
      if (!pOut.ok) throw new Error(`split failed on "${targetId}" (outside): ${pOut.errorMessage}`);
      const cOf = (b: SliceBody): [number, number, number] => [
        0.5 * (b.mesh.bounds.min[0] + b.mesh.bounds.max[0]),
        0.5 * (b.mesh.bounds.min[1] + b.mesh.bounds.max[1]),
        0.5 * (b.mesh.bounds.min[2] + b.mesh.bounds.max[2]),
      ];
      const cIn = cOf(pIn.body);
      const cOut = cOf(pOut.body);
      const dx = cOut[0] - cIn[0], dy = cOut[1] - cIn[1], dz = cOut[2] - cIn[2];
      const dLen = Math.hypot(dx, dy, dz);
      if (!(dLen >= 1e-3)) {
        throw new Error(`split gap=${gap} requires a parting cutter separating inside and outside halves along a distinct direction`);
      }
      const ux = dx / dLen, uy = dy / dLen, uz = dz / dLen;
      partingDir = Math.abs(ux) >= 0.95
        ? [ux >= 0 ? 1 : -1, 0, 0]
        : Math.abs(uy) >= 0.95
          ? [0, uy >= 0 ? 1 : -1, 0]
          : Math.abs(uz) >= 0.95
            ? [0, 0, uz >= 0 ? 1 : -1]
            : [ux, uy, uz];
      baseInNode = inNode;
      baseOutNode = outNode;
    }
    if (keepRaw === 'both') {
      const inId = tupleAlias ? tupleAlias[0] : `${outId}_in`;
      const outHalfId = tupleAlias ? tupleAlias[1] : `${outId}_out`;
      if (inId === outHalfId) {
        throw new Error(`split keep=both requires two distinct half identifiers, got duplicate "${inId}"`);
      }
      const exIn = localBodies.get(inId);
      const exOut = localBodies.get(outHalfId);
      if ((exIn && inId !== targetId && inId !== toolId) || (exOut && outHalfId !== targetId && outHalfId !== toolId)) {
        throw new Error(`Duplicate body identifier "${exIn && inId !== targetId && inId !== toolId ? inId : outHalfId}" from split keep=both`);
      }
      let inIdx: number;
      let outIdx: number;
      if (gap > 1e-6 && baseInNode && baseOutNode) {
        // De Morgan gap kerf: inside = (hull ∩ cutter) ∩ (cutter - h·u), outside = (hull \ cutter) \ (cutter + h·u)
        // guarantees inside ∩ outside = ∅ with zero ghost slivers at cutter back faces (#6035).
        const h = gap * 0.5;
        const baseInIdx = ctx.pushNode(baseInNode);
        const baseOutIdx = ctx.pushNode(baseOutNode);
        const inShiftIdx = ctx.pushNode({ kind: 'translate', parent: toolRef, offset: [-partingDir[0] * h || 0, -partingDir[1] * h || 0, -partingDir[2] * h || 0] });
        const outShiftIdx = ctx.pushNode({ kind: 'translate', parent: toolRef, offset: [partingDir[0] * h || 0, partingDir[1] * h || 0, partingDir[2] * h || 0] });
        inNode = { kind: 'intersect', left: { node: baseInIdx, side: 'solid' }, right: { node: inShiftIdx, side: 'solid' } };
        outNode = { kind: 'difference', parent: { node: baseOutIdx, side: 'solid' }, tool: { node: outShiftIdx, side: 'solid' } };
        const pIn2 = ctx.tryExtraNodeSlice(inNode);
        if (!pIn2.ok) throw new Error(`split failed on "${targetId}" (inside gap=${gap}): ${pIn2.errorMessage}`);
        const pOut2 = ctx.tryExtraNodeSlice(outNode);
        if (!pOut2.ok) throw new Error(`split failed on "${targetId}" (outside gap=${gap}): ${pOut2.errorMessage}`);
        inIdx = ctx.pushNode(inNode);
        outIdx = ctx.pushNode(outNode);
      } else {
        const pIn = ctx.tryExtraNodeSlice(inNode);
        if (!pIn.ok) throw new Error(`split failed on "${targetId}" (inside): ${pIn.errorMessage}`);
        const pOut = ctx.tryExtraNodeSlice(outNode);
        if (!pOut.ok) throw new Error(`split failed on "${targetId}" (outside): ${pOut.errorMessage}`);
        inIdx = ctx.pushNode(inNode);
        outIdx = ctx.pushNode(outNode);
      }
      targetRec.consumed = true;
      toolRec.consumed = true;
      if (!tupleAlias) {
        localBodies.set(outId, {
          nodeIdx: inIdx,
          rootIdx: targetRec.rootIdx,
          consumed: true,
          splitGroup: { posId: inId, negId: outHalfId, normal: partingDir },
          color: targetRec.color,
          material: targetRec.material,
        });
      }
      localBodies.set(inId, { nodeIdx: inIdx, rootIdx: targetRec.rootIdx, side: 'solid', consumed: false, color: targetRec.color, material: targetRec.material });
      localBodies.set(outHalfId, { nodeIdx: outIdx, rootIdx: targetRec.rootIdx, side: 'solid', consumed: false, color: targetRec.color, material: targetRec.material });
      return;
    }
    const keptNode = keepRaw === 'inside' ? inNode : outNode;
    const probe = ctx.tryExtraNodeSlice(keptNode);
    if (!probe.ok) throw new Error(`split failed on "${targetId}": ${probe.errorMessage}`);
    const keptIdx = ctx.pushNode(keptNode);
    toolRec.consumed = true;
    if (outId === targetId) {
      targetRec.nodeIdx = keptIdx;
      targetRec.side = 'solid';
      targetRec.loftMeta = undefined;
    } else {
      targetRec.consumed = true;
      localBodies.set(outId, { nodeIdx: keptIdx, rootIdx: targetRec.rootIdx, side: 'solid', consumed: false, color: targetRec.color, material: targetRec.material });
    }
    return;
  }
  const gap = kv.gap !== undefined ? evalLengthExpr(kv.gap, env, 'split gap') : 0;
  if (!Number.isFinite(gap) || gap < 0) {
    throw new Error(`Invalid split gap "${kv.gap}" (expected finite number >= 0)`);
  }
  const specCount = Number(kv.plane !== undefined) + Number(kv.axis !== undefined) + Number(kv.normal !== undefined);
  if (specCount !== 1) {
    throw new Error('split requires exactly one of plane=xy|xz|yz, axis=x|y|z, normal=[nx,ny,nz], or tool=<cutterBodyId>');
  }
  let axis: 'x' | 'y' | 'z' = 'z';
  let normal: [number, number, number] | undefined;
  let normalLen = 1;
  let planeBaseAt = 0;
  const axisOfNormal = (v: readonly [number, number, number]): 'x' | 'y' | 'z' =>
    Math.abs(v[0]) >= Math.abs(v[1]) && Math.abs(v[0]) >= Math.abs(v[2]) ? 'x' : Math.abs(v[1]) >= Math.abs(v[2]) ? 'y' : 'z';
  if (kv.plane !== undefined) {
    const rawPlane = unquote(kv.plane);
    const p = rawPlane.toLowerCase();
    if (p === 'xy') axis = 'z';
    else if (p === 'xz') axis = 'y';
    else if (p === 'yz') axis = 'x';
    else {
      const pRec = planes.get(rawPlane);
      if (!pRec) {
        const cands = [...planes.keys()];
        throw new Error(`Unknown plane "${rawPlane}" in split (expected xy | xz | yz or a defined construction plane${cands.length > 0 ? `; candidates: ${cands.join(', ')}` : ''})`);
      }
      const pn = pRec.plane.normal;
      const len = Math.hypot(pn[0], pn[1], pn[2]) || 1;
      normal = [pn[0] / len, pn[1] / len, pn[2] / len];
      axis = axisOfNormal(normal);
      planeBaseAt = dot3(pRec.plane.origin, normal);
    }
  } else if (kv.axis !== undefined) {
    const a = unquote(kv.axis).toLowerCase();
    if (a === 'x' || a === 'y' || a === 'z') axis = a;
    else throw new Error(`Invalid split axis "${kv.axis}" (expected x | y | z)`);
  } else if (kv.normal !== undefined) {
    normal = parseVec3(kv.normal, env, [0, 0, 1], 'scalar', 'split normal');
    normalLen = Math.hypot(normal[0], normal[1], normal[2]);
    if (!Number.isFinite(normalLen) || normalLen <= 1e-9) throw new Error('split normal must be a non-zero vector');
    axis = axisOfNormal(normal);
  }
  const at = planeBaseAt + (kv.at !== undefined ? evalLengthExpr(kv.at, env, 'split at') : 0);
  if (!Number.isFinite(at)) throw new Error(`Invalid split at "${kv.at}"`);
  const keepRaw = kv.keep !== undefined ? unquote(kv.keep).toLowerCase() : 'positive';
  if (keepRaw !== 'both' && keepRaw !== 'positive' && keepRaw !== 'negative') {
    throw new Error(`Invalid split keep "${keepRaw}" (expected both | positive | negative)`);
  }
  if (gap > 0 && keepRaw !== 'both') {
    throw new Error('split gap= requires keep=both');
  }
  if (tupleAlias && keepRaw !== 'both') {
    throw new Error(`split with keep=${keepRaw} expects a single alias "as <id>", not a 2-tuple`);
  }
  const outId = tupleAlias ? targetId : resolveAlias(kv, trailingAlias, targetId, 'split', localBodies);
  const parentRef = { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' };
  const hasGap = keepRaw === 'both' && gap > 1e-6;
  let posIdx = -1;
  let negIdx = -1;
  if (hasGap) {
    const gapHalf = gap * 0.5 * normalLen;
    const baseNode: ModelNode = { kind: 'split', parent: parentRef, axis, ...(normal ? { normal } : {}), at };
    const posProbe = ctx.tryExtraNodeSlice({ ...baseNode, at: at + gapHalf, outputSide: 'positive' });
    if (!posProbe.ok) throw new Error(`split failed on "${targetId}": ${posProbe.errorMessage}`);
    const negProbe = ctx.tryExtraNodeSlice({ ...baseNode, at: at - gapHalf, outputSide: 'negative' });
    if (!negProbe.ok) throw new Error(`split failed on "${targetId}": ${negProbe.errorMessage}`);
    const baseProbe = ctx.tryExtraNodeSlice(baseNode);
    if (!baseProbe.ok) throw new Error(`split failed on "${targetId}": ${baseProbe.errorMessage}`);
    const baseIdx = ctx.pushNode(baseNode);
    negIdx = ctx.pushNode({ kind: 'split', parent: { node: baseIdx, side: 'negative' }, axis, ...(normal ? { normal } : {}), at: at - gapHalf, outputSide: 'negative' });
    posIdx = ctx.pushNode({ kind: 'split', parent: { node: baseIdx, side: 'positive' }, axis, ...(normal ? { normal } : {}), at: at + gapHalf, outputSide: 'positive' });
  } else {
    const splitNode: ModelNode = { kind: 'split', parent: parentRef, axis, ...(normal ? { normal } : {}), at, ...(keepRaw === 'both' ? {} : { outputSide: keepRaw }) };
    const probe = ctx.tryExtraNodeSlice(splitNode);
    if (!probe.ok) throw new Error(`split failed on "${targetId}": ${probe.errorMessage}`);
    posIdx = ctx.pushNode(splitNode);
    negIdx = posIdx;
  }
  if (keepRaw === 'both') {
    const posId = tupleAlias ? tupleAlias[0] : `${outId}_pos`;
    const negId = tupleAlias ? tupleAlias[1] : `${outId}_neg`;
    if (posId === negId) {
      throw new Error(`split keep=both requires two distinct half identifiers, got duplicate "${posId}"`);
    }
    const existingPos = localBodies.get(posId);
    const existingNeg = localBodies.get(negId);
    if ((existingPos && posId !== targetId) || (existingNeg && negId !== targetId)) {
      throw new Error(`Duplicate body identifier "${existingPos && posId !== targetId ? posId : negId}" from split keep=both`);
    }
    const effNormal: [number, number, number] = normal
      ? (() => { const l = Math.hypot(normal[0], normal[1], normal[2]) || 1; return [normal[0] / l, normal[1] / l, normal[2] / l]; })()
      : axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];
    targetRec.consumed = true;
    if (!tupleAlias) {
      localBodies.set(outId, { nodeIdx: posIdx, rootIdx: posIdx, consumed: true, splitGroup: { posId, negId, normal: effNormal }, color: targetRec.color, material: targetRec.material });
    }
    localBodies.set(negId, { nodeIdx: negIdx, rootIdx: negIdx, side: 'negative', consumed: false, color: targetRec.color, material: targetRec.material });
    localBodies.set(posId, { nodeIdx: posIdx, rootIdx: posIdx, side: 'positive', consumed: false, color: targetRec.color, material: targetRec.material });
    return;
  }
  const side: Side = keepRaw;
  if (outId === targetId) {
    targetRec.nodeIdx = posIdx;
    targetRec.side = side;
    targetRec.loftMeta = undefined;
  } else {
    targetRec.consumed = true;
    localBodies.set(outId, { nodeIdx: posIdx, rootIdx: posIdx, side, consumed: false, color: targetRec.color, material: targetRec.material });
  }
}

function emitOffsetFace(
  rawHeader: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, 'offset_face');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_OFFSET_FACE_KEYS, 'offset_face');
  const targetRec = localBodies.get(targetId);
  if (!targetRec || targetRec.consumed) {
    const grp = targetRec?.splitGroup;
    if (grp) {
      throw new Error(`Unknown body "${targetId}" in offset_face (split keep=both created halves: ${grp.posId}, ${grp.negId}; candidates: ${grp.posId}, ${grp.negId})`);
    }
    throw new Error(`Unknown body "${targetId}" in offset_face`);
  }
  if (kv.face === undefined) throw new Error('offset_face requires face=<name|top|bottom|front|back|left|right>');
  const dRaw = kv.d ?? kv.distance;
  if (dRaw === undefined) throw new Error('offset_face requires d=<mm>');
  const distance = evalLengthExpr(dRaw, env, 'offset_face d');
  if (!Number.isFinite(distance) || Math.abs(distance) <= 1e-9) {
    throw new Error('offset_face requires a non-zero finite distance d');
  }
  const outId = resolveAlias(kv, trailingAlias, targetId, 'offset_face', localBodies);
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx, targetRec.side);
  if (!slice.ok) throw new Error(`offset_face cannot inspect "${targetId}": ${slice.errorMessage}`);
  const rawFaceTok = unquote(kv.face);
  const faceNames = isFaceSelectorDsl(rawFaceTok)
    ? evaluateFaceSelectorDsl(slice.body.mesh, rawFaceTok, targetId, 'offset_face')
    : [resolveFaceNameOnBody(slice.body, kv.face, targetId, 'offset_face')];
  let curNodeIdx = targetRec.nodeIdx;
  let curSide: Side = targetRec.side ?? 'solid';
  for (const faceName of faceNames) {
    const stepSlice = curNodeIdx === targetRec.nodeIdx && curSide === (targetRec.side ?? 'solid')
      ? slice
      : ctx.evaluateTargetSlice(curNodeIdx, curSide);
    if (!stepSlice.ok) throw new Error(`offset_face cannot inspect "${targetId}": ${stepSlice.errorMessage}`);
    const sigs = buildFaceSigMap(stepSlice.body, [faceName]);
    if (!Object.prototype.hasOwnProperty.call(sigs, faceName)) {
      throw new Error(`offset_face could not capture an individual signature for face "${faceName}" on "${targetId}"`);
    }
    const node: ModelNode = {
      kind: 'offset-face',
      parent: { node: curNodeIdx, side: curSide },
      faces: [faceName],
      distance,
      sigs,
    } as ModelNode;
    const probe = ctx.tryExtraNodeSlice(node);
    if (!probe.ok) throw new Error(`offset_face failed on "${targetId}": ${probe.errorMessage}`);
    curNodeIdx = ctx.pushNode(node);
    curSide = 'solid';
  }
  const nodeIdx = curNodeIdx;
  if (outId === targetId) {
    targetRec.nodeIdx = nodeIdx;
    targetRec.side = 'solid';
    targetRec.loftMeta = undefined;
  } else {
    targetRec.consumed = true;
    localBodies.set(outId, { nodeIdx, rootIdx: nodeIdx, consumed: false, color: targetRec.color, material: targetRec.material });
  }
}

function emitDeleteFace(
  rawHeader: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  void env;
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, 'delete_face');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_DELETE_FACE_KEYS, 'delete_face');
  const targetRec = localBodies.get(targetId);
  if (!targetRec) throw new Error(`Unknown body "${targetId}" in delete_face`);
  if ((kv.face === undefined) === (kv.faces === undefined)) throw new Error('delete_face requires exactly one of face=<name> or faces=["<k1>", ...]');
  const generalized = parseStrictBool(kv.generalized, 'generalized', false);
  const expandCoaxial = kv.expand_coaxial !== undefined ? parseStrictBool(kv.expand_coaxial, 'expand_coaxial', false) : undefined;
  const rawList: string[] = kv.face !== undefined
    ? [kv.face]
    : (() => {
        const trimmed = kv.faces.trim();
        if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) throw new Error(`Invalid delete_face faces "${kv.faces}" (expected ["<k1>", ...])`);
        const items = splitTopLevelCommas(trimmed.slice(1, -1)).map((s) => s.trim()).filter(Boolean);
        if (items.length === 0) throw new Error('delete_face faces list must contain at least one face');
        return items;
      })();
  const outId = resolveAlias(kv, trailingAlias, targetId, 'delete_face', localBodies);
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx, targetRec.side);
  if (!slice.ok) throw new Error(`delete_face cannot inspect "${targetId}": ${slice.errorMessage}`);
  const resolvedFaces: string[] = [];
  for (const item of rawList) {
    const itemTok = unquote(item);
    if (isFaceSelectorDsl(itemTok)) {
      const names = evaluateFaceSelectorDsl(slice.body.mesh, itemTok, targetId, 'delete_face');
      for (const nm of names) if (!resolvedFaces.includes(nm)) resolvedFaces.push(nm);
      continue;
    }
    const sem = resolveSemanticCurvedOrFilletFaces(slice.body, item, targetId, 'delete_face', { allowMultiple: true });
    const names = sem.matched ? sem.names : [resolveFaceNameOnBody(slice.body, item, targetId, 'delete_face')];
    for (const nm of names) if (!resolvedFaces.includes(nm)) resolvedFaces.push(nm);
  }
  const useGeneralized = generalized || resolvedFaces.length > 1 || expandCoaxial !== undefined;
  const sigs = useGeneralized ? undefined : buildFaceSigMap(slice.body, resolvedFaces);
  const node: ModelNode = {
    kind: 'delete-face',
    parent: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' },
    faces: resolvedFaces as [string, ...string[]],
    ...(useGeneralized ? { generalized: true } : {}),
    ...(expandCoaxial !== undefined ? { expandCoaxial } : {}),
    ...(sigs && Object.keys(sigs).length > 0 ? { sigs } : {}),
  } as ModelNode;
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`delete_face failed on "${targetId}": ${probe.errorMessage}`);
  const nodeIdx = ctx.pushNode(node);
  if (outId === targetId) {
    targetRec.nodeIdx = nodeIdx;
    targetRec.side = 'solid';
    targetRec.loftMeta = undefined;
  } else {
    targetRec.consumed = true;
    localBodies.set(outId, { nodeIdx, rootIdx: nodeIdx, consumed: false, color: targetRec.color, material: targetRec.material });
  }
}

export function tryEmitDirectShapingStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord> = new Map(),
  failedSketches: ReadonlySet<string> = new Set(),
  planes: ReadonlyMap<string, PlaneRecord> = new Map(),
): boolean {
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^split_face\s+(.+)$/i))) { emitSplitFace(m[1], env, ctx, localBodies, sketches, failedSketches); return true; }
  if ((m = text.match(/^paint_face\s+(.+)$/i))) { emitPaintFace(m[1], ctx, localBodies); return true; }
  if ((m = text.match(/^split\s+(.+)$/i))) { emitSplit(m[1], env, ctx, localBodies, planes); return true; }
  if ((m = text.match(/^offset_face\s+(.+)$/i))) { emitOffsetFace(m[1], env, ctx, localBodies); return true; }
  if ((m = text.match(/^delete_face\s+(.+)$/i))) { emitDeleteFace(m[1], env, ctx, localBodies); return true; }
  return false;
}

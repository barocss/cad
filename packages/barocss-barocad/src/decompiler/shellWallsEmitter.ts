import type { ModelNode, StudioDoc } from '@barocss/cad-model/doc';
import { stripShellSeamSuffix } from '../compiler/shellMultiThickness.js';
import { evaluateNodeParentBodyCached } from '../compiler/sliceEvalCache.js';
import { SHELL_DIR_NAMES, dot3, fmtNum } from './transformFolding.js';

function bestDirForNormal(normal: readonly [number, number, number]): string | undefined {
  let bestDir: string | undefined;
  let bestDot = 0.55;
  for (const [dirName, dirVec] of SHELL_DIR_NAMES) {
    const d = dot3(normal, dirVec);
    if (d > bestDot) {
      bestDot = d;
      bestDir = dirName;
    }
  }
  return bestDir;
}

function dirOfFaceName(
  parentBody: ReturnType<typeof evaluateNodeParentBodyCached>,
  faceName: string,
  allowCurved = false,
): string | undefined {
  if (!parentBody) return undefined;
  const target = stripShellSeamSuffix(faceName);
  for (const face of parentBody.mesh.faces) {
    if (!face.name || !face.normal) continue;
    if (face.nativeFaces && face.nativeFaces.length > 0) {
      const exactNative = face.nativeFaces.find((nf) => nf.name === faceName);
      if (exactNative) {
        if (!allowCurved && exactNative.kind !== 'plane') return undefined;
        return exactNative.normal ? bestDirForNormal(exactNative.normal) : undefined;
      }
      const baseMatches = face.nativeFaces.filter((nf) => stripShellSeamSuffix(nf.name) === target);
      if (baseMatches.length > 0) {
        const planar = baseMatches.find((nf) => nf.kind === 'plane');
        const chosen = planar ?? (allowCurved ? baseMatches[0] : undefined);
        return chosen?.normal ? bestDirForNormal(chosen.normal) : undefined;
      }
    }
    const memberNames = face.brepFaceNames && face.brepFaceNames.length > 0
      ? face.brepFaceNames
      : face.name.split('+');
    const rawMembers = [...new Set(memberNames.map(stripShellSeamSuffix).filter(Boolean))];
    if (rawMembers.length === 1 && rawMembers[0] === target) {
      if (!allowCurved && face.kind !== 'plane') return undefined;
      return bestDirForNormal(face.normal);
    }
  }
  return undefined;
}

function pickModalThickness(entries: readonly { dir: string; t: number }[]): number {
  const counts = new Map<string, { t: number; count: number; sideCount: number }>();
  for (const e of entries) {
    const key = fmtNum(e.t);
    const cur = counts.get(key) ?? { t: e.t, count: 0, sideCount: 0 };
    cur.count += 1;
    if (e.dir !== 'bottom' && e.dir !== 'top') cur.sideCount += 1;
    counts.set(key, cur);
  }
  let best: { t: number; count: number; sideCount: number } | undefined;
  for (const cur of counts.values()) {
    if (!best) {
      best = cur;
      continue;
    }
    if (cur.count > best.count) {
      best = cur;
    } else if (cur.count === best.count) {
      if (cur.sideCount > best.sideCount) best = cur;
      else if (cur.sideCount === best.sideCount && cur.t < best.t) best = cur;
    }
  }
  return best ? best.t : 1;
}

export function emitShellWallsLine(
  node: Extract<ModelNode, { kind: 'shell-walls' }>,
  parentId: string,
  doc: StudioDoc,
): string {
  const parentBody = evaluateNodeParentBodyCached(doc, node.parent);
  const openNames: string[] = 'version' in node
    ? [...node.open]
    : [node.opening, node.secondOpening, node.thirdOpening, node.fourthOpening].filter(
      (n): n is string => typeof n === 'string' && n.length > 0,
    );

  const openDirs: string[] = [];
  for (const faceName of openNames) {
    const bestDir = dirOfFaceName(parentBody, faceName, true);
    if (bestDir && !openDirs.includes(bestDir)) openDirs.push(bestDir);
  }
  const openArg = openDirs.length === 0
    ? ' open=none'
    : openDirs.length === 1
      ? ` open=${openDirs[0]}`
      : ` open=[${openDirs.join(', ')}]`;

  const dirEntries: { dir: string; t: number }[] = [];
  for (const [faceName, tVal] of Object.entries(node.walls)) {
    const dir = dirOfFaceName(parentBody, faceName);
    if (dir && Number.isFinite(tVal) && tVal > 0) {
      dirEntries.push({ dir, t: tVal });
    }
  }
  const baseT = pickModalThickness(dirEntries);
  const tol = 1e-6;
  let floorT: number | undefined;
  let ceilingT: number | undefined;
  const sideOverrides: string[] = [];
  for (const e of dirEntries) {
    if (Math.abs(e.t - baseT) <= tol) continue;
    if (e.dir === 'bottom') floorT = e.t;
    else if (e.dir === 'top') ceilingT = e.t;
    else sideOverrides.push(`${e.dir}=${fmtNum(e.t)}`);
  }
  const floorArg = floorT !== undefined ? ` floor_t=${fmtNum(floorT)}` : '';
  const ceilingArg = ceilingT !== undefined ? ` ceiling_t=${fmtNum(ceilingT)}` : '';
  const mapArg = sideOverrides.length > 0 ? ` face_thickness={${sideOverrides.join(', ')}}` : '';
  return `shell ${parentId} t=${fmtNum(baseT)}${openArg}${floorArg}${ceilingArg}${mapArg}`;
}

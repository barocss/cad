import { NODE_EXTRA_FIELDS } from '../doc/types';
import { isObj, isVec3 } from '../util/guards';

export const boxShellWalls = [
  { key: 'bottomWall', label: 'Bottom wall', normal: [0, 0, -1] },
  { key: 'frontWall', label: 'Front wall', normal: [0, -1, 0] },
  { key: 'rightWall', label: 'Right wall', normal: [1, 0, 0] },
  { key: 'backWall', label: 'Back wall', normal: [0, 1, 0] },
  { key: 'leftWall', label: 'Left wall', normal: [-1, 0, 0] },
  { key: 'topWall', label: 'Top wall', normal: [0, 0, 1] },
] as const;

export function sameWallNormal(value: unknown, direction: readonly number[]): boolean {
  return isVec3(value) && direction.every((coordinate, i) => coordinate === value[i]);
}

/** Return the kept walls of distinct original openings, on one cardinal box. */
export function boxShellOpeningWalls(...normals: readonly unknown[]) {
  const openings = normals.map(direction => boxShellWalls.find(side => sameWallNormal(direction, side.normal)));
  if (openings.includes(undefined) || new Set(openings).size !== openings.length) return;
  return boxShellWalls.filter(side => !openings.includes(side));
}

export const disconnectedShellWalls = 'Four-opening per-face Shell would leave two opposite retained walls disconnected.';

export function oppositeKeptWalls(walls: readonly { normal: readonly number[] }[]): boolean {
  return walls.length === 2 && walls[0].normal.every((component, axis) => component === -walls[1].normal[axis]);
}

export const PER_FACE_WALL_KEY_PREFIX = 'wall:';

export function perFaceWallKey(faceName: string): string {
  return `${PER_FACE_WALL_KEY_PREFIX}${faceName}`;
}

export function perFaceWallLabel(faceName: string, allNames: readonly string[]): string {
  const short = (name: string) => {
    const dot = name.indexOf('.');
    return dot >= 0 && dot + 1 < name.length ? name.slice(dot + 1) : name;
  };
  const labelName = allNames.filter(other => short(other) === short(faceName)).length === 1
    ? short(faceName)
    : faceName;
  return `${labelName} wall`;
}

function perFaceSignatureProblem(sig: unknown): string | null {
  if (!isObj(sig) || (sig.k !== 'plane' && sig.k !== 'curved') || !isVec3(sig.p)
    || typeof sig.s !== 'number' || !Number.isFinite(sig.s) || !(sig.s > 0)) {
    return 'Per-face Shell needs one valid planar or curved signature per face.';
  }
  if (sig.k === 'plane' && !isVec3(sig.d)) return 'Per-face Shell planar signature needs a valid unit normal.';
  if (sig.k === 'curved' && sig.d !== undefined && sig.d !== null) return 'Per-face Shell curved signature must omit normal.';
  if (sig.r !== undefined && (typeof sig.r !== 'number' || !Number.isFinite(sig.r) || !(sig.r > 0))) {
    return 'Per-face Shell signature radius must be positive and finite.';
  }
  if (sig.n !== undefined && (!Number.isInteger(sig.n) || Number(sig.n) < 1)) {
    return 'Per-face Shell signature piece count must be a positive integer.';
  }
  return null;
}

/** Preserve the stored ownership of the kept faces and every original opening. */
export function shellWallFieldsProblem(node: Record<string, unknown>): string | null {
  if (Object.hasOwn(node, 'version')) {
    if (node.version !== 2) return 'Per-face Shell has an unsupported version.';
    const allowedV2 = new Set(['kind', 'version', 'parent', 'open', 'walls', 'join', ...NODE_EXTRA_FIELDS]);
    if (Object.keys(node).some(key => !allowedV2.has(key))) return 'Per-face Shell has an unsupported field.';
    const { parent, open, walls, join, sigs } = node;
    if (!isObj(parent) || !Number.isInteger(parent.node) || Number(parent.node) < 0 || parent.side !== 'solid' ||
      Object.keys(parent).length !== 2) {
      return 'Per-face Shell needs a valid solid parent body.';
    }
    if (!Array.isArray(open) || open.some(name => typeof name !== 'string' || !name || name.includes('+') || /#\d+$/.test(name)) ||
      new Set(open).size !== open.length) {
      return 'Per-face Shell needs distinct logical face names without seam halves.';
    }
    if (join !== undefined && join !== 'sharp' && join !== 'arc') {
      return 'Per-face Shell join must be Sharp or Round.';
    }
    if (!isObj(walls) || Object.keys(walls).length === 0 ||
      Object.keys(walls).some(name => !name || name.includes('+') || /#\d+$/.test(name) || open.includes(name)) ||
      !Object.values(walls).every(value => typeof value === 'number' && Number.isFinite(value) && value > 0)) {
      return 'Per-face Shell needs positive finite wall thicknesses for every kept logical face.';
    }
    const names = [...open, ...Object.keys(walls)];
    if (!isObj(sigs) || Object.keys(sigs).length !== names.length || names.some(name => !Object.hasOwn(sigs, name))) {
      return 'Per-face Shell needs one signature for every opened and kept face.';
    }
    for (const name of names) {
      const problem = perFaceSignatureProblem(sigs[name]);
      if (problem) return problem;
    }
    return null;
  }
  const allowed = new Set(['kind', 'parent', 'opening', 'secondOpening', 'thirdOpening', 'fourthOpening', 'walls', ...NODE_EXTRA_FIELDS]);
  if (Object.keys(node).some(key => !allowed.has(key))) return 'Per-face Shell has an unsupported field.';
  const { parent, opening, secondOpening, thirdOpening, fourthOpening, walls, sigs } = node;
  if (!isObj(parent) || !Number.isInteger(parent.node) || Number(parent.node) < 0 || parent.side !== 'solid' ||
    Object.keys(parent).length !== 2 || (opening !== null && (typeof opening !== 'string' || !opening || opening.includes('+'))))
    return 'Per-face Shell needs an exact original opening on its solid.';
  if (secondOpening !== undefined && (opening === null || typeof secondOpening !== 'string' || !secondOpening || secondOpening.includes('+') || secondOpening === opening))
    return 'Per-face Shell needs a distinct second original opening.';
  if (thirdOpening !== undefined && (opening === null || secondOpening === undefined || typeof thirdOpening !== 'string'
    || !thirdOpening || thirdOpening.includes('+') || thirdOpening === opening || thirdOpening === secondOpening))
    return 'Per-face Shell needs a distinct third original opening and a second original opening.';
  if (fourthOpening !== undefined && (thirdOpening === undefined || typeof fourthOpening !== 'string' || !fourthOpening
    || fourthOpening.includes('+') || fourthOpening === opening || fourthOpening === secondOpening || fourthOpening === thirdOpening))
    return 'Per-face Shell needs four distinct original openings.';
  const openings = [opening, secondOpening, thirdOpening, fourthOpening].filter((name): name is string => typeof name === 'string');
  if (!isObj(walls) || Object.keys(walls).length !== 6 - openings.length || openings.some(name => Object.hasOwn(walls, name))
    || !Object.values(walls).every(value => typeof value === 'number' && Number.isFinite(value) && value > 0))
    return opening === null ? 'Closed per-face Shell needs six positive wall thicknesses on its original solid.'
      : secondOpening === undefined ? 'Per-face Shell needs one opening and five positive wall thicknesses on its original solid.'
      : thirdOpening === undefined ? 'Per-face Shell needs one positive thickness for each of the four kept walls.'
        : fourthOpening === undefined ? 'Per-face Shell needs one positive thickness for each of the three kept walls.'
          : 'Per-face Shell needs one positive thickness for each of the two kept walls.';
  const names = [...openings, ...Object.keys(walls)];
  if (!isObj(sigs) || Object.keys(sigs).length !== 6 || names.some(name => !name || name.includes('+') || !Object.hasOwn(sigs, name)))
    return 'Per-face Shell needs all six original face signatures.';
  for (const name of names) {
    const sig = sigs[name];
    if (!isObj(sig) || sig.k !== 'plane' || !isVec3(sig.p) || typeof sig.s !== 'number' || !Number.isFinite(sig.s) || !(sig.s > 0) ||
      sig.r !== undefined || (sig.n !== undefined && sig.n !== 1) || !isVec3(sig.d))
      return 'Per-face Shell needs one exact planar signature per original face.';
  }
  const signatureDirection = (name: string) => (sigs[name] as { d: readonly number[] }).d;
  const kept = opening === null ? boxShellWalls : boxShellOpeningWalls(...openings.map(signatureDirection));
  if (!kept || !kept.every(side => Object.keys(walls).some(name => sameWallNormal(signatureDirection(name), side.normal))))
    return opening === null ? 'Closed per-face Shell needs six distinct cardinal walls.'
      : secondOpening === undefined ? 'Per-face Shell needs an original cardinal opening and its five cardinal walls.'
      : thirdOpening === undefined ? 'Per-face Shell needs two original cardinal openings and their four kept cardinal walls.'
        : fourthOpening === undefined ? 'Per-face Shell needs three distinct original cardinal openings and their three kept walls.'
          : 'Per-face Shell needs four distinct original cardinal openings and their two kept walls.';
  if (fourthOpening !== undefined && oppositeKeptWalls(kept)) return disconnectedShellWalls;
  return null;
}

// Part-level per-face Shell orchestration beyond unplaced cardinal boxes (#800).
// Unwraps rigid/uniform-scaled `part.moved` chains to exact local recipes when present (e.g. placed
// cardinal boxes and placed capsule/revolve stock), otherwise runs `perFaceShell` on the live B-rep.
import { perFaceShell, groupLogicalFaces } from '../blend/per-face-shell.js';
import { BrepError } from '../brep/brep-core.js';
import { type BrepAffine } from '../brep/brep-transform.js';
import { kernelDiagnosticOf } from '../core/barocss-error.js';
import { ExtrudedProfileLimits } from '../features/extruded-profile-solid.js';
import type { Point } from '../types.js';
import { cardinalBoxOf } from '../brep/cardinal-box.js';
import {
  closedBoxShellWithWalls,
  boxShellWithWalls,
  twoOpeningBoxShellWithWalls,
  threeOrFourOpeningBoxShellWithWalls,
} from './part-box-shell.js';
import { checkExpected, expectOf } from './part-expect.js';
import type { CadPartFeature, Part, Result, Tools } from './part-model.js';
import { affine, brepOf, movedMass } from './part-runtime.js';
import { dot } from '../core/vec3.js';

import { isPlainRecord } from '../core/kernel-ssot-utils.js';

type ShellWallsFeature = Extract<CadPartFeature, { kind: 'shell-walls' }>;

interface AffineChain {
  readonly base: Part;
  readonly matrix: BrepAffine['matrix'];
  readonly offset: Point;
  readonly uniformScale: number;
}

function unwrapMovedAffine(part: Part): AffineChain | null {
  let cur: Part = part;
  let m: BrepAffine['matrix'] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  let o: Point = [0, 0, 0];
  let steps = 0;
  while (!cur.history && cur.moved) {
    steps++;
    const step = cur.moved;
    const sm = step.m, so = step.o;
    // world = m * (sm * x + so) + o = (m * sm) * x + (m * so + o)
    const nextM: BrepAffine['matrix'] = [
      m[0] * sm[0] + m[1] * sm[3] + m[2] * sm[6],
      m[0] * sm[1] + m[1] * sm[4] + m[2] * sm[7],
      m[0] * sm[2] + m[1] * sm[5] + m[2] * sm[8],
      m[3] * sm[0] + m[4] * sm[3] + m[5] * sm[6],
      m[3] * sm[1] + m[4] * sm[4] + m[5] * sm[7],
      m[3] * sm[2] + m[4] * sm[5] + m[5] * sm[8],
      m[6] * sm[0] + m[7] * sm[3] + m[8] * sm[6],
      m[6] * sm[1] + m[7] * sm[4] + m[8] * sm[7],
      m[6] * sm[2] + m[7] * sm[5] + m[8] * sm[8],
    ];
    const nextO: Point = [
      dot(m, so) + o[0],
      m[3] * so[0] + m[4] * so[1] + m[5] * so[2] + o[1],
      m[6] * so[0] + m[7] * so[1] + m[8] * so[2] + o[2],
    ];
    m = nextM;
    o = nextO;
    cur = step.from;
  }
  if (!steps) return null;
  const det = m[0] * (m[4] * m[8] - m[5] * m[7])
    - m[1] * (m[3] * m[8] - m[5] * m[6])
    + m[2] * (m[3] * m[7] - m[4] * m[6]);
  if (!(Number.isFinite(det) && det > 0)) return null;
  const k = Math.cbrt(det);
  if (!(k > 0)) return null;
  // Verify orthogonal scaled matrix (`(M/k)^T (M/k) == I` within tolerance).
  for (let i = 0; i < 3; i++) {
    for (let j = i; j < 3; j++) {
      const dotCol = (m[i] * m[j] + m[3 + i] * m[3 + j] + m[6 + i] * m[6 + j]) / (k * k);
      const want = i === j ? 1 : 0;
      if (Math.abs(dotCol - want) > 1e-6) return null;
    }
  }
  return { base: cur, matrix: m, offset: o, uniformScale: k };
}

function translatePerFaceError(cause: unknown, fail: Tools['fail']): never {
  if (cause instanceof BrepError) {
    const diag = kernelDiagnosticOf(cause);
    const cat = (cause.details as { category?: unknown } | undefined)?.category;
    const raw = cause.message.replace(/^B-rep: /, '');
    const bracket = /^\[([A-Z0-9_]+)\]\s*(.*)$/s.exec(raw);
    const code = bracket?.[1];
    const outDiag = code ? { ...(diag ?? {}), diagnosticCode: code } : diag;
    if (cat === 'SELECTION') fail('SELECTION', raw, outDiag);
    if (cat === 'REFERENCE') fail('REFERENCE', raw, outDiag);
    if (cat === 'PARAMETER') fail('PARAMETER', raw, outDiag);
    if (cat === 'INPUT') fail('INPUT', raw, outDiag);
    if (cat === 'CAPABILITY') fail('CAPABILITY', raw, outDiag);
    if (code === 'SHELL_DISCONNECTED') fail('CAPABILITY', raw, outDiag);
    if (code === 'SHELL_NO_HOLLOW' || code === 'WALL_TOO_THIN' || code === 'OFFSET_FOLDS' || code === 'WALL_NEAR_RADIUS') {
      fail('PARAMETER', raw, outDiag);
    }
    fail('GEOMETRY', raw, outDiag);
  }
  throw cause;
}

/**
 * Evaluate generalized per-face Shell (`shell-walls` with `open: string[]` or `join`).
 * Retains certified cardinal box exactness for moved boxes and exact closed-form mass for revolved parts.
 */
export function perFaceShellOperation(
  part: Part,
  f: ShellWallsFeature,
  t: Tools,
): () => Result {
  const { fail, at } = t;
  if (f.opening !== undefined || f.secondOpening !== undefined || f.thirdOpening !== undefined || f.fourthOpening !== undefined) {
    fail('INPUT', 'Per-face Shell cannot mix legacy cardinal opening fields with open[].');
  }
  const openRaw = f.open;
  if (!Array.isArray(openRaw) || !openRaw.every(name => typeof name === 'string' && name.length > 0)) {
    return fail('INPUT', 'Per-face Shell needs an array of valid open face names (empty when closed).');
  }
  const openList = [...openRaw];
  if (new Set(openList).size !== openList.length) {
    fail('INPUT', 'Per-face Shell open faces must be distinct.');
  }
  const join = f.join;
  if (join !== undefined && join !== 'sharp' && join !== 'arc') {
    fail('INPUT', 'Shell join must be sharp or arc.');
  }
  const rawWalls = f.walls;
  if (!isPlainRecord(rawWalls)) {
    fail('INPUT', 'Per-face Shell needs a wall thickness map keyed by face name.');
  }
  const minT = ExtrudedProfileLimits.minimumLengthMM;
  const walls: Record<string, number> = {};
  for (const [name, value] of Object.entries(rawWalls)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < minT) {
      fail('PARAMETER', `Per-face Shell thickness for "${name}" must be at least ${minT} mm.`);
    }
    walls[name] = value;
  }

  const expect = expectOf(f, fail);

  return () => {
    const worldBrep = brepOf(part, f.target);
    if (expect) checkExpected(worldBrep, expect, false, 'shell-walls', fail, groupLogicalFaces(worldBrep).faceToGroup);

    // Unwrap pure rigid / uniform-scaled placed boxes so all 0..4 box openings reuse exact cardinal construction!
    const moved = unwrapMovedAffine(part);
    if (moved && join === undefined && moved.base.solid.kind === 'upright' && openList.length <= 4) {
      const baseBrep = brepOf(moved.base, f.target);
      const cardinal = cardinalBoxOf(baseBrep);
      const baseGroups = groupLogicalFaces(baseBrep).groups.map(g => g.name).sort();
      const worldGroups = groupLogicalFaces(worldBrep).groups.map(g => g.name).sort();
      if (cardinal && baseGroups.length === 6 && JSON.stringify(baseGroups) === JSON.stringify(worldGroups)) {
        const scaledWalls: Record<string, number> = {};
        for (const [k, v] of Object.entries(walls)) scaledWalls[k] = v / moved.uniformScale;
        const result = openList.length === 0
          ? closedBoxShellWithWalls(moved.base.solid.solid, baseBrep, scaledWalls, at, fail)
          : openList.length === 1
            ? boxShellWithWalls(moved.base.solid.solid, baseBrep, openList[0], scaledWalls, at, fail)
            : openList.length === 2
              ? twoOpeningBoxShellWithWalls(moved.base.solid.solid, baseBrep, [openList[0], openList[1]], scaledWalls, at, fail)
              : threeOrFourOpeningBoxShellWithWalls(moved.base.solid.solid, baseBrep, openList as [string, string, string] | [string, string, string, string], scaledWalls, at, fail);
        const worldSolid = affine({ kind: 'upright', solid: result.solid }, moved.matrix, moved.offset);
        return { kind: 'solid', parts: [{ solid: worldSolid }] };
      }
    }

    // Also pass closed-form `revolved` recipe when available on canonical or rigid-moved revolved solids.
    const revolved = !moved ? part.revolved : moved.base.revolved;
    try {
      const solved = perFaceShell(worldBrep, walls, openList, {
        id: at,
        join,
        minimumThicknessMM: minT,
        ...(revolved && !moved ? { revolved } : {}),
      });
      if (moved && solved.mass) {
        const mass = solved.mass;
        void movedMass;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: solved.brep }, mass }] };
      }
      return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: solved.brep }, ...(solved.mass ? { mass: solved.mass } : {}) }] };
    } catch (cause) {
      translatePerFaceError(cause, fail);
    }
  };
}

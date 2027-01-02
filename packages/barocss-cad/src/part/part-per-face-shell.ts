// Part-level per-face Shell orchestration beyond unplaced cardinal boxes (#800).
// Unwraps rigid/uniform-scaled `part.moved` chains to exact local recipes when present (e.g. placed
// cardinal boxes and placed capsule/revolve stock), otherwise runs `perFaceShell` on the live B-rep.
import { perFaceShell, perFaceExtrudedPrismHollowBrep, groupLogicalFaces } from '../blend/per-face-shell.js';
import { BrepError, checkBrepStrict, type Brep } from '../brep/brep-core.js';
import { withCavities } from '../brep/brep-glue.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { type BrepAffine, transformBrep } from '../brep/brep-transform.js';
import { type BrokenReferenceExpectedHint } from '../brep/tnp-reference-diagnostics.js';
import { kernelDiagnosticOf } from '../core/barocss-error.js';
import { ExtrudedProfileLimits } from '../features/extruded-profile-solid.js';
import { brepFromPrismatic } from '../features/prismatic-solid.js';
import type { Point } from '../types.js';
import { cardinalBoxOf } from '../brep/cardinal-box.js';
import {
  closedBoxShellWithWalls,
  boxShellWithWalls,
  twoOpeningBoxShellWithWalls,
  threeOrFourOpeningBoxShellWithWalls,
} from './part-box-shell.js';
import { checkExpected, expectOf } from './part-expect.js';
import { finishEdges } from './part-finish.js';
import type { CadPartFeature, Part, Result, Solid, Tools } from './part-model.js';
import { affine, boolean, brepOf, movedMass } from './part-runtime.js';
import { cross, dot, len, sub, unit } from '../core/vec3.js';
import { evaluateCurve } from '../nurbs/eval.js';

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
function tryFinishedHistoryPerFaceShell(
  part: Part,
  worldBrep: Brep,
  walls: Readonly<Record<string, number>>,
  openList: string[],
  join: 'sharp' | 'arc' | undefined,
  minT: number,
  at: string,
  fail: Tools['fail'],
): Solid | null {
  if (!part.history || part.history.base.slabs.length !== 1) return null;
  const { base, finishes } = part.history;
  const baseBrep = brepFromPrismatic(base, { id: `${at}_base` });
  const baseGroups = groupLogicalFaces(baseBrep).groups;
  const openSet = new Set(openList);

  const wallValues = Object.values(walls);
  if (!wallValues.length) return null;
  const fallbackT = Math.min(...wallValues);
  const lookupWall = (faceName: string): number | undefined => {
    if (walls[faceName] !== undefined) return walls[faceName];
    const stripped = faceName.replace(/#\d+$/, '');
    return walls[stripped];
  };

  const baseWalls: Record<string, number> = {};
  for (const g of baseGroups) {
    if (openSet.has(g.name)) continue;
    const w = lookupWall(g.name) ?? (g.faces[0]?.name ? lookupWall(g.faces[0].name) : undefined) ?? fallbackT;
    baseWalls[g.name] = w;
  }

  const baseEdgeConvex = new Map<string, boolean>();
  for (const e of baseBrep.edges) {
    if (!e.name || e.coedges.length !== 2) continue;
    const c0 = baseBrep.coedges.find(c => c.id === e.coedges[0]);
    const c1 = baseBrep.coedges.find(c => c.id === e.coedges[1]);
    if (!c0 || !c1 || c0.faceId === c1.faceId) continue;
    const f0 = baseBrep.faces.find(f => f.id === c0.faceId);
    const f1 = baseBrep.faces.find(f => f.id === c1.faceId);
    if (!f0?.analytic || !f1?.analytic || f0.analytic.kind !== 'plane' || f1.analytic.kind !== 'plane') continue;
    const s0 = f0.sense === 'reversed' ? -1 : 1;
    const s1 = f1.sense === 'reversed' ? -1 : 1;
    const n0: Point = [f0.analytic.normal[0] * s0, f0.analytic.normal[1] * s0, f0.analytic.normal[2] * s0];
    const n1: Point = [f1.analytic.normal[0] * s1, f1.analytic.normal[1] * s1, f1.analytic.normal[2] * s1];
    const t0 = e.tRange[0], t1 = e.tRange[1], dt = (t1 - t0) * 1e-4;
    const tRaw = sub(evaluateCurve(e.curve, 0.5 * (t0 + t1) + dt), evaluateCurve(e.curve, 0.5 * (t0 + t1) - dt));
    if (len(tRaw) <= 1e-12) continue;
    const tEdge = unit(tRaw);
    const t0Dir: Point = c0.sense === 'forward' ? tEdge : [-tEdge[0], -tEdge[1], -tEdge[2]];
    baseEdgeConvex.set(e.name, dot(cross(n0, n1), t0Dir) > 0);
  }

  for (const fin of finishes) {
    if (fin.kind !== 'fillet' || fin.radii) return null;
    for (const edgeName of fin.edges) {
      const parts = edgeName.split('|');
      if (parts.length !== 2) return null;
      if (baseEdgeConvex.get(edgeName) === false) return null;
      if (parts.some(n => openSet.has(n) || openSet.has(n.replace(/#\d+$/, '')))) {
        fail('CAPABILITY', `${edgeName} borders an open face: finish the opening's edges after the shell`);
      }
      const tA = baseWalls[parts[0]] ?? baseWalls[parts[0].replace(/#\d+$/, '')];
      const tB = baseWalls[parts[1]] ?? baseWalls[parts[1].replace(/#\d+$/, '')];
      if (tA === undefined || tB === undefined) return null;
      // Convex outer fillet of radius r > min(tA, tB) only maps to an equal-radius inner fillet when tA == tB.
      if (fin.size > Math.min(tA, tB) + 1e-9 && Math.abs(tA - tB) > 1e-9) return null;
    }
  }

  const built = perFaceExtrudedPrismHollowBrep(baseBrep, baseWalls, openList, {
    id: at,
    join,
    minimumThicknessMM: minT,
  });
  if (!built) return null;

  let hollowPart: Part = { solid: { kind: 'brep', brep: built.hollowBrep } };
  const mapInnerFace = (n: string): string => {
    const stripped = n.replace(/#\d+$/, '');
    if (stripped === built.bottomTag || n === built.bottomTag) return `${at}.floor`;
    if (stripped === built.topTag || n === built.topTag) return `${at}.ceiling`;
    return `${at}.in.${stripped}`;
  };

  for (const fin of finishes) {
    const jobs = new Map<number, string[]>();
    for (const edgeName of fin.edges) {
      const [pA, pB] = edgeName.split('|');
      const tEdge = baseWalls[pA] ?? baseWalls[pA.replace(/#\d+$/, '')]!;
      const innerR = fin.size - tEdge;
      if (!(innerR > 1e-9)) continue;
      const key = Math.round(innerR * 1e9) / 1e9;
      const mappedEdge = [mapInnerFace(pA), mapInnerFace(pB)].sort().join('|');
      jobs.set(key, [...(jobs.get(key) ?? []), mappedEdge]);
    }
    let jobIdx = 0;
    for (const [innerR, edges] of jobs) {
      const curHollowBrep = brepOf(hollowPart, `${at}_hollow`);
      const known = new Set(curHollowBrep.edges.map(e => e.name));
      if (edges.some(e => !known.has(e))) return null;
      hollowPart = {
        solid: finishEdges(hollowPart, edges, innerR, 'fillet', `${at}_in_${fin.id}${jobIdx ? `_${jobIdx}` : ''}`, fail),
      };
      jobIdx++;
    }
  }

  const finalHollowBrep = hollowPart.solid.kind === 'brep'
    ? transformBrep(hollowPart.solid.brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] }, nm => nm.split(`${at}_in_`).join(`${at}.in.`))
    : brepOf(hollowPart, `${at}_hollow`);

  const outSolid: Solid = built.closed
    ? { kind: 'brep', brep: withCavities(worldBrep, finalHollowBrep, { family: 'shell', id: at }) }
    : boolean(part.solid, { kind: 'brep', brep: finalHollowBrep }, 'difference', at);
  const outBrep = outSolid.kind === 'brep' ? outSolid.brep : brepOf({ solid: outSolid }, at);
  if (!checkBrepStrict(outBrep).valid) return null;
  const vOrig = brepMassProperties(worldBrep, 1).volume;
  const vOut = brepMassProperties(outBrep, 1).volume;
  if (!Number.isFinite(vOut) || !(vOut > 1e-6) || !(vOut < vOrig - 1e-6)) return null;
  return outSolid;
}

export function perFaceShellOperation(
  part: Part,
  f: ShellWallsFeature,
  t: Tools,
  uniformFallback?: (
    tUniform: number,
    openNames: string[],
    expect?: ReadonlyMap<string, BrokenReferenceExpectedHint> | null,
  ) => Result,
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
      // Only recover on post-extrude finished bodies (`part.history`) when `worldBrep` face/open names
      // already passed validation (never overriding SELECTION / INPUT / REFERENCE errors).
      const cat = cause instanceof BrepError ? (cause.details as { category?: unknown } | undefined)?.category : undefined;
      if (part.history && !moved && cat !== 'SELECTION' && cat !== 'INPUT' && cat !== 'REFERENCE') {
        const vals = Object.values(walls);
        const isUniform = join === undefined && vals.length > 0 && Math.max(...vals) - Math.min(...vals) <= 1e-9;
        if (isUniform && uniformFallback) {
          return uniformFallback(vals[0], openList, expect);
        }
        const historySolid = tryFinishedHistoryPerFaceShell(part, worldBrep, walls, openList, join, minT, at, fail);
        if (historySolid) {
          return { kind: 'solid', parts: [{ solid: historySolid }] };
        }
      }
      translatePerFaceError(cause, fail);
    }
  };
}

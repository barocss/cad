// Pure worker-side robot continuous collision sweep and workspace mapping tasks (arch #915).
import { convexHull } from '@barocss/cad';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { JointTree } from '@barocss/cad-model/robot/joints';
import { sweepTimed, type TimedPath, type TimedSweep } from '@barocss/cad-model/robot/ccd';
import { sweepLinks } from '@barocss/cad-model/robot/sweep';
import { workspaceMap, type WorkspaceMap } from '@barocss/cad-model/robot/workspace';

/** Minimal geometry snapshot per body needed by `sweepLinks` (no display normals/edges/detail tiers). */
export interface RobotLinkBodyMesh {
  positions: Float64Array | Float32Array;
  indices: Uint32Array;
}

export type RobotPartMeshes = Record<string, RobotLinkBodyMesh[]>;

export interface RobotSweepInput {
  tree: JointTree;
  partMeshes: RobotPartMeshes;
  path: TimedPath;
  maxSamples?: number;
}

export interface RobotWorkspaceInput {
  tree: JointTree;
  partMeshes: RobotPartMeshes;
  samples: number;
  h: number;
  contactFree: boolean;
  endLink?: string;
}

/** Extract minimal `{ positions, indices }` snapshots for every link part in `tree`. */
export function collectRobotPartMeshes(
  tree: JointTree,
  readBodies: (part: string) => readonly BodyResult[] | undefined,
): RobotPartMeshes {
  const out: RobotPartMeshes = {};
  for (const link of tree.links) {
    const bodies = readBodies(link.id);
    if (!bodies?.length) continue;
    out[link.id] = bodies.map(b => ({
      positions: b.mesh.positions,
      indices: b.mesh.indices,
    }));
  }
  return out;
}

function asBodyResults(meshes: RobotLinkBodyMesh[] | undefined): readonly BodyResult[] | undefined {
  if (!meshes?.length) return undefined;
  return meshes.map(m => ({ mesh: m } as unknown as BodyResult));
}

function deepestLink(tree: JointTree): string {
  const depth = (id: string): number => {
    const j = tree.joints.find(x => x.child === id);
    return j ? 1 + depth(j.parent) : 0;
  };
  return tree.links.reduce((best, link) => (depth(link.id) > depth(best.id) ? link : best), tree.links[0]).id;
}

/** Run `sweepLinks` + `sweepTimed` in a worker or headless context. */
export function runRobotSweep(input: RobotSweepInput): TimedSweep {
  const links = sweepLinks(
    input.tree,
    part => asBodyResults(input.partMeshes[part]),
    pts => convexHull(pts).positions,
  );
  return sweepTimed(input.tree, links, input.path, input.maxSamples !== undefined ? { maxSamples: input.maxSamples } : {});
}

/** Run `sweepLinks` + `workspaceMap` in a worker or headless context. */
export function runRobotWorkspace(input: RobotWorkspaceInput): WorkspaceMap {
  const end = input.endLink ?? deepestLink(input.tree);
  const links = sweepLinks(
    input.tree,
    part => asBodyResults(input.partMeshes[part]),
    pts => convexHull(pts).positions,
  );
  const own = input.tree.joints.find(j => j.child === end)?.origin ?? [0, 0, 0];
  const hull = links.find(l => l.link === end)?.hull;
  let tool: number[] | undefined;
  let far = -1;
  if (hull) {
    for (let i = 0; i < hull.length; i += 3) {
      const d = Math.hypot(hull[i] - own[0], hull[i + 1] - own[1], hull[i + 2] - own[2]);
      if (d > far) {
        far = d;
        tool = [hull[i], hull[i + 1], hull[i + 2]];
      }
    }
  }
  return workspaceMap(input.tree, {
    link: end,
    samples: input.samples,
    h: input.h,
    ...(tool ? { tool } : {}),
    ...(input.contactFree ? { links } : {}),
  });
}

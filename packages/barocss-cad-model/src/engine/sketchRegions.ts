import type { DocPlane, LoopSegment, ModelNode, SketchNode } from '../doc/types';
import { loopOf, ringDistance } from '../sketch/loops';
import { resolveSketchDims } from '../sketch/reopen';
import { insideRing, signedArea } from './geom2';
import { refusal } from './refusal';
import { sampleLoop } from '../app/profiles';

/**
 * Normalizes optional `region` / `regions` fields on an Extrude or Revolve node
 * into a deduplicated, ascending-sorted list of non-negative integer region indices,
 * or `null` when the node operates on the whole sketch.
 */
export function normalizedNodeRegions(node: { readonly region?: number; readonly regions?: readonly number[] }): number[] | null {
  if (node.regions !== undefined) {
    if (!Array.isArray(node.regions) || node.regions.length === 0) {
      throw refusal('BAD_REFERENCE', 'Selected regions must be a non-empty list of region indices.');
    }
    const unique = new Set<number>();
    for (const r of node.regions) {
      if (typeof r !== 'number' || !Number.isSafeInteger(r) || r < 0) {
        throw refusal('BAD_REFERENCE', `Invalid region index: ${String(r)}.`);
      }
      unique.add(r);
    }
    return [...unique].sort((a, b) => a - b);
  }
  if (node.region !== undefined) {
    if (typeof node.region !== 'number' || !Number.isSafeInteger(node.region) || node.region < 0) {
      throw refusal('BAD_REFERENCE', `Invalid region index: ${String(node.region)}.`);
    }
    return [node.region];
  }
  return null;
}

/**
 * Extracts a single closed region (index 0 = outer loop, 1..N = `regions[i - 1]`)
 * from a finished sketch along with any holes strictly enclosed by that region,
 * preserving side tags and sketch plane placement.
 */
export function extractSketchRegionNode(
  rawSource: ModelNode | undefined,
  resolvedSource: SketchNode,
  regionIndex: number,
  params?: Readonly<Record<string, number>>,
): SketchNode {
  const resolved = resolveSketchDims(resolvedSource, params ?? {});
  const allOuters = [loopOf(resolved, params), ...(resolved.regions ?? [])];
  if (!Number.isInteger(regionIndex) || regionIndex < 0 || regionIndex >= allOuters.length || !allOuters[regionIndex]?.length) {
    throw refusal('BAD_REFERENCE', `Region ${regionIndex + 1} does not exist in the source sketch.`);
  }
  const outer = allOuters[regionIndex];
  const outerRings = allOuters.map(loop => sampleLoop(loop));
  const outerAreas = outerRings.map(ring => Math.abs(signedArea(ring)));
  const matchedHoles: LoopSegment[][] = [];
  const matchedHoleIndices: number[] = [];
  for (let hi = 0; hi < (resolved.holes?.length ?? 0); hi++) {
    const hole = resolved.holes![hi];
    if (!hole.length) continue;
    const holeRing = sampleLoop(hole);
    if (!holeRing.length) continue;
    let bestParent = -1;
    let bestArea = Infinity;
    for (let oi = 0; oi < outerRings.length; oi++) {
      const cand = outerRings[oi];
      const probe = holeRing.find(pt => ringDistance(pt, cand) > 1e-6) ?? holeRing[0];
      if (insideRing(probe, cand) && outerAreas[oi] < bestArea) {
        bestArea = outerAreas[oi];
        bestParent = oi;
      }
    }
    if (bestParent === regionIndex) {
      matchedHoles.push(hole);
      matchedHoleIndices.push(hi);
    }
  }
  const rawOuterTags = regionIndex === 0 ? resolved.sideTags?.outer : resolved.sideTags?.regions?.[regionIndex - 1];
  const outerTags = rawOuterTags?.length === outer.length ? [...rawOuterTags] : undefined;
  const holeTagsList = matchedHoleIndices.map((hi, idx) => {
    const tags = resolved.sideTags?.holes?.[hi];
    return tags?.length === matchedHoles[idx].length ? [...tags] : undefined;
  });
  const allHoleTagsValid = matchedHoles.length > 0 && holeTagsList.every((t): t is string[] => Array.isArray(t));
  const sideTags = outerTags
    ? {
        outer: outerTags,
        ...(allHoleTagsValid ? { holes: holeTagsList } : {}),
      }
    : undefined;
  const planePlacement: { planeRef?: number; plane?: DocPlane } = rawSource?.kind === 'sketch' && rawSource.planeRef !== undefined
    ? { planeRef: rawSource.planeRef }
    : resolvedSource.plane
      ? { plane: structuredClone(resolvedSource.plane) }
      : {};
  return {
    kind: 'sketch',
    profile: 'loop',
    segments: structuredClone(outer),
    ...(matchedHoles.length ? { holes: structuredClone(matchedHoles) } : {}),
    ...(sideTags ? { sideTags } : {}),
    ...planePlacement,
  };
}

// Document-level validation for direct face-edit recipes (offset-face, replace-face, delete-face).
import type { BodyRef, OffsetPlaneRef } from './types';
import type { Sig } from './refTypes';
import { textRecord } from './validateHelpers';
import {
  deleteFaceRecipeProblem, exactSemicylinderCapAfterWall, exactSemicylinderCapSource,
  exactSemicylinderRadialBoreSource, exactSemicylinderSecondOffset, exactSemicylinderWallAfterReplacement,
  faceEditNodeProblem, isAnnularCapOffsetSource, isAnnularReplacementSource, isBoredPlateHole,
  isBoredPlateOffsetBase, isBoredPlateReplacementSource, isBoxReplacementSource,
  isCylinderReplacementSource, isDerivedPlanarReplacementSource, isDraftedFaceReplacementSource, isExactCylinderFaceEditChain,
  isExactCylinderThicken, isPairedElbowInletOffsetSource, isPairedElbowOutletOffsetSource,
  isPairedFiveSpanCapPlaneSource, isStraightHexagonalExtrusion, isStraightPolygonOffsetSource,
  isStraightPolygonReplacementSource, offsetSourceBase, pairedFiveSpanOppositeReplacementSourceIndex,
  perpendicularAnnularOffsetEnd, sweepOffsetPlaneSource, throughHoleStockIndex,
} from './validateFaceEditSources';

export {
  offsetFaceNodeProblem, isStraightHexagonalExtrusion, isStraightPolygonReplacementSource,
  isStraightPolygonOffsetSource, isBoredPlateHole, isBoredPlateReplacementSource,
  isAnnularReplacementSource, isAnnularCapOffsetSource, exactSemicylinderCapSource,
  exactSemicylinderSecondOffset, exactSemicylinderCapAfterWall, exactSemicylinderWallAfterReplacement,
  isExactCylinderOffsetChain, isExactCylinderFaceEditChain, isBoredCapOffsetSource,
  isBoredPlateOffsetSource, isBoxReplacementSource, isBoxWallReplacementSource,
  isBoxCapOffsetSource, isCylinderReplacementSource, isDerivedPlanarReplacementSource, isDraftedFaceReplacementSource,
  isDraftedCapReplacementSource, isBoredPlateHealSource, exactSemicylinderRadialBoreSource,
  radialBoreDeleteFaces, isDeleteFaceFilletSource, cylindricalBossTopFace,
  planarDeleteFaceTarget, planarDeleteFaceDirection, isPairedElbowOutletOffsetSource,
  perpendicularAnnularOffsetEnd, isPairedFiveSpanCapPlaneSource, sweepOffsetPlaneSource,
  isPairedFiveSpanOutletPlaneSource, pairedFiveSpanOppositeReplacementSourceIndex,
  isPairedElbowInletOffsetSource,
} from './validateFaceEditSources';

/** Walk backwards through rigid translate/rotate wrappers to find the underlying authored solid node. */
function unwrapRigidTransforms(nodes: readonly unknown[], index: number): { baseIndex: number; hasTransform: boolean } | undefined {
  const seen = new Set<number>();
  let cur = index;
  let hasTransform = false;
  while (!seen.has(cur)) {
    seen.add(cur);
    const node = nodes[cur];
    if (!textRecord(node)) return undefined;
    if (node.kind === 'translate' || node.kind === 'rotate') {
      const p = node.parent;
      if (!textRecord(p) || p.side !== 'solid' || typeof p.node !== 'number' || !Number.isSafeInteger(p.node) || p.node < 0 || p.node >= cur) {
        return undefined;
      }
      hasTransform = true;
      cur = p.node;
      continue;
    }
    return { baseIndex: cur, hasTransform };
  }
  return undefined;
}

/** Check raw face-edit recipes in the root model and its placed or pending part definitions. */
export function directFaceDocumentProblem(input: unknown): string | null {
  const stack: unknown[] = [input], seen = new Set<object>();
  while (stack.length) {
    const value = stack.pop();
    if (!textRecord(value) || seen.has(value)) continue;
    seen.add(value);
    const parameters = textRecord(value.parameters) ? value.parameters as Record<string, number> : {};
    const boredPlateOffsets = new Set<number>();
    const boxCapOffsets = new Set<number>();
    if (Array.isArray(value.nodes)) for (const [index, node] of value.nodes.entries()) {
      if (!textRecord(node)) continue;
      if (node.kind === 'delete-face') {
        const problem = deleteFaceRecipeProblem(node, value.nodes, index, parameters);
        if (problem) return problem;
        continue;
      }
      if (node.kind !== 'offset-face' && node.kind !== 'replace-face') continue;
      const label = node.kind === 'offset-face' ? 'Offset face' : 'Replace face';
      const problem = faceEditNodeProblem(node, index, node.kind);
      if (problem) return problem;
      if (node.sigs === undefined) return `${label}: the selected face needs its stored individual signature.`;
      if (node.target !== undefined) {
        const target = node.target as OffsetPlaneRef;
        const source = value.nodes[target.body.node];
        if (!textRecord(source) || source.id !== target.feature ||
            value.nodes.filter(candidate => textRecord(candidate) && candidate.id === target.feature).length !== 1) {
          return `${label}: the reference feature identity is missing, changed or ambiguous.`;
        }
      }
      const parentIndex = (node.parent as BodyRef).node;
      const [face] = node.faces as [string];
      const signature = (node.sigs as Record<string, Sig>)[face];
      if (node.kind === 'replace-face') {
        if (node.sheet !== undefined) {
          const sheetBody = value.nodes[(node.sheet as BodyRef).node];
          if (signature.k !== 'plane' || !textRecord(sheetBody) || sheetBody.suppressed || sheetBody.held !== undefined)
            return 'Replace face: sheet target requires a planar source face and an active preceding open surface sheet.';
          continue;
        }
        if (isPairedFiveSpanCapPlaneSource(value.nodes, parentIndex, face) ||
            pairedFiveSpanOppositeReplacementSourceIndex(value.nodes, parentIndex, face) !== undefined) {
          const donor = value.nodes[(node.target as OffsetPlaneRef).body.node];
          if (signature.k !== 'plane' || !textRecord(donor) || donor.suppressed || donor.held !== undefined)
            return 'Replace face: the paired sweep needs its original planar cap and an available reference body.';
          continue;
        }
        if (isExactCylinderThicken(value.nodes[parentIndex]) || isExactCylinderFaceEditChain(value.nodes, parentIndex)) {
          const originalCap = exactSemicylinderCapSource(value.nodes, parentIndex, parameters)?.upperFace === face;
          if (signature.k !== 'plane' || (!originalCap && !exactSemicylinderCapAfterWall(value.nodes, parentIndex, parameters, face)))
            return 'Replace face: pick the original upper cap of an Exact semicylinder, with at most one original wall Offset.';
          continue;
        }
        if (!isBoxReplacementSource(value.nodes, parentIndex) && !isDraftedFaceReplacementSource(value.nodes, parentIndex) &&
            !isStraightPolygonReplacementSource(value.nodes, value.nodes[parentIndex]) && !isBoredPlateReplacementSource(value.nodes, parentIndex) &&
            !isCylinderReplacementSource(value.nodes, parentIndex) && !isAnnularReplacementSource(value.nodes, parentIndex) &&
            !isDerivedPlanarReplacementSource(value.nodes, parentIndex))
          return 'Replace face: select a supported extrusion or a cap with a supported through bore.';
        continue;
      }
      const rawParent = value.nodes[parentIndex];
      if (!textRecord(rawParent)) return 'Offset face: a supported solid parent is required.';
      const unwrapped = (rawParent.kind === 'translate' || rawParent.kind === 'rotate')
        ? unwrapRigidTransforms(value.nodes, parentIndex)
        : { baseIndex: parentIndex, hasTransform: false };
      if (!unwrapped) return 'Offset face: a supported solid parent is required.';
      if (unwrapped.hasTransform && node.target !== undefined) {
        return 'Offset face: a transformed parent needs a signed distance.';
      }
      const effectiveParentIndex = unwrapped.baseIndex;
      const parent = value.nodes[effectiveParentIndex];
      if (!textRecord(parent)) return 'Offset face: a supported solid parent is required.';
      if (parent.kind === 'sweep-curve') {
        if (signature.k !== 'plane' || !(isPairedElbowOutletOffsetSource(value.nodes, effectiveParentIndex, face)
          || isPairedElbowInletOffsetSource(value.nodes, effectiveParentIndex, face)
          || perpendicularAnnularOffsetEnd(value.nodes, effectiveParentIndex, face)))
          return 'Offset face: the Exact Sweep needs a supported original straight end and a signed distance.';
        if (node.target !== undefined) {
          if (!sweepOffsetPlaneSource(value.nodes, effectiveParentIndex, face))
            return 'Offset face: To plane needs an admitted original straight Sweep cap.';
          const reference = value.nodes[(node.target as OffsetPlaneRef).body.node];
          if (!textRecord(reference) || reference.suppressed || reference.held !== undefined)
            return 'Offset face: the reference body must remain available and unsuppressed.';
        }
        continue;
      }
      if (isExactCylinderThicken(parent)) {
        const source = exactSemicylinderCapSource(value.nodes, effectiveParentIndex, parameters);
        const axial = signature.k === 'plane' && source?.faces.includes(face);
        const radial = signature.k === 'curved' && source?.skins.includes(face);
        if (!axial && !radial)
          return 'Offset face: pick an original axial cap or cylindrical wall of an Exact semicylinder.';
        if (radial && node.target !== undefined) return 'Offset face: an original Exact semicylinder wall needs a signed distance.';
        continue;
      }
      if (isExactCylinderFaceEditChain(value.nodes, effectiveParentIndex)) {
        const second = exactSemicylinderSecondOffset(value.nodes, effectiveParentIndex, parameters, face);
        const afterReplace = exactSemicylinderWallAfterReplacement(value.nodes, effectiveParentIndex, parameters, face);
        const expected = afterReplace || second?.nextKind === 'cylinder' ? 'curved' : 'plane';
        if ((!second && !afterReplace) || signature.k !== expected || node.target !== undefined)
          return 'Offset face: follow one signed Offset of the original Exact semicylinder with the other wall, or pair an original wall with the original upper cap.';
        continue;
      }
      const bore = exactSemicylinderRadialBoreSource(value.nodes, effectiveParentIndex, parameters);
      if (bore) {
        if (signature.k !== 'curved' || face !== bore.wallFace || node.target !== undefined)
          return 'Offset face: pick the original outer wall of the radial through-bore semicylinder and give a signed distance.';
        continue;
      }
      if (signature.k === 'curved') {
        if (parent.kind === 'base-feature') {
          if (node.target !== undefined) return 'Offset face: frozen base features take a signed distance.';
          continue;
        }
        const derivedBase = offsetSourceBase(value.nodes, effectiveParentIndex);
        const derivedNode = derivedBase !== undefined ? value.nodes[derivedBase] : parent;
        if (textRecord(derivedNode) && (derivedNode.kind === 'split-line' || derivedNode.kind === 'split-face'
          || derivedNode.kind === 'split' || derivedNode.kind === 'shell' || derivedNode.kind === 'delete-face')) {
          if (node.target !== undefined) return 'Offset face: derived cylindrical faces take a signed distance.';
          continue;
        }
        if (!isCylinderReplacementSource(value.nodes, effectiveParentIndex) && !isBoredPlateHole(value.nodes, effectiveParentIndex)
          && !isAnnularReplacementSource(value.nodes, effectiveParentIndex))
          return 'Offset face: radial offset needs a straight circular extrusion or one straight through bore in an upright plate or tube.';
        continue;
      }
      if (isAnnularReplacementSource(value.nodes, effectiveParentIndex)) {
        if (!isAnnularCapOffsetSource(value.nodes, effectiveParentIndex, parameters))
          return 'Offset face: the annular cap needs one original upright coaxial through Hole in a forward circular Extrude.';
        const stock = value.nodes[throughHoleStockIndex(value.nodes, effectiveParentIndex)!] as Record<string, unknown>;
        if (node.target !== undefined || (face !== `${stock.id}.top` && face !== `${stock.id}.bottom`))
          return 'Offset face: an original annular cap needs a signed distance.';
        continue;
      }
      const offsetBase = offsetSourceBase(value.nodes, effectiveParentIndex);
      if (parent.kind === 'offset-face' && offsetBase !== undefined && isAnnularReplacementSource(value.nodes, offsetBase))
        return 'Offset face: an annular cap offset needs the original Hole parent; chained cap offsets are unsupported.';
      if (boredPlateOffsets.has(effectiveParentIndex) || isBoredPlateOffsetBase(value.nodes, effectiveParentIndex)) {
        if (node.target !== undefined) return 'Offset face: this through-hole plate face needs a signed distance.';
        boredPlateOffsets.add(index);
        continue;
      }
      if (boxCapOffsets.has(effectiveParentIndex) || isBoxReplacementSource(value.nodes, effectiveParentIndex)) {
        if (node.target !== undefined) return 'Offset face: this box cap needs a signed distance.';
        boxCapOffsets.add(index);
        continue;
      }
      if (parent.kind === 'draft' || parent.kind === 'offset-face') continue;
      if (parent.kind === 'base-feature') {
        if (node.target !== undefined) return 'Offset face: frozen base features take a signed distance.';
        continue;
      }
      if (parent.kind === 'split' || parent.kind === 'split-line' || parent.kind === 'split-face' || parent.kind === 'shell' || parent.kind === 'delete-face') {
        if (node.target !== undefined) return 'Offset face: split and shelled bodies take a signed distance.';
        continue;
      }
      if (parent.kind === 'extrude') {
        if (typeof parent.draft === 'number' && Number.isFinite(parent.draft) && parent.draft !== 0) continue;
        if (isStraightHexagonalExtrusion(value.nodes, parent) || isStraightPolygonOffsetSource(value.nodes, parent)) continue;
      }
      return 'Offset face: the parent must be Draft, a drafted extrusion, a box, a supported straight polygon extrusion, a supported through-hole plate, or a previous face offset.';
    }
    if (Array.isArray(value.instances)) for (const instance of value.instances) if (textRecord(instance)) stack.push(instance.doc);
    if (textRecord(value.pendingParts)) for (const pending of Object.values(value.pendingParts)) if (textRecord(pending)) stack.push(pending.doc);
  }
  return null;
}
export const offsetFaceDocumentProblem = directFaceDocumentProblem;

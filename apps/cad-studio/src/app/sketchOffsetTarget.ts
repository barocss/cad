import { shapeNode } from '@barocss/cad-model/sketch';
import type { SketchShape } from '@barocss/cad-model/sketch';
import type { SketchState } from '../viewport/Viewport';
import { draftShapeOrder } from './sketchControls';

const isCompletedOpenChain = (s: SketchShape | null | undefined): boolean =>
  !!s && !s.construction && s.kind === 'polygon' && !s.closed && !s.pending && s.points.length >= 2;

/** The existing offset target: active closed shape, otherwise the latest completed closed outline. */
export function sketchOffsetTarget(sketch: SketchState) {
  const shape = sketch.shape && shapeNode(sketch.shape) ? sketch.shape
    : [...(sketch.done ?? [])].reverse().find(candidate => !candidate.construction && shapeNode(candidate));
  return shape ? { shape, index: draftShapeOrder(sketch).indexOf(shape) } : null;
}

/** Open-chain offset target (completed open line/arc polyline when no closed outline target exists). */
export function sketchOpenChainOffsetTarget(sketch: SketchState) {
  const activePending = sketch.shape?.kind === 'polygon' && !sketch.shape.closed && sketch.shape.pending;
  if (activePending) return null;
  const shape = isCompletedOpenChain(sketch.shape)
    ? sketch.shape!
    : [...(sketch.done ?? [])].reverse().find(candidate => isCompletedOpenChain(candidate));
  return shape ? { shape, index: draftShapeOrder(sketch).indexOf(shape) } : null;
}

export function sketchOffsetReadiness(sketch: SketchState, linkedInsetAvailable: boolean) {
  const target = sketchOffsetTarget(sketch);
  const canLinkInset = linkedInsetAvailable && !sketch.association && !sketch.shape && !sketch.done?.length;
  return { target, canLinkInset, showDistance: !!target || canLinkInset };
}

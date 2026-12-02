// Structured editing-rule notes for NodeEditor, quarantined inside AuditDisclosure
// instead of stacking always-visible manual paragraphs inside the feature form.
import type { ModelNode } from '@barocss/cad-model/doc';
import { circularPatternOverlapDiagnostic } from '@barocss/cad-model/engine/circularPatternSpan';
import { isShellKind } from '@barocss/cad-model/engine';

export interface NodeEditorNote {
  id: string;
  label: string;
  detail: string;
  ariaLabel?: string;
}

/** Collect pre-emptive editing rules/limits for the active feature node. */
export function collectNodeEditorNotes(
  node: ModelNode | undefined,
  fieldKeys: ReadonlySet<string>,
  index: number,
  nodesLength: number,
): NodeEditorNote[] {
  if (!node) return [];
  const notes: NodeEditorNote[] = [];

  if (isShellKind(node.kind) && fieldKeys.has('shellOpening')) {
    notes.push({
      id: 'shell-opening',
      label: 'Shell opening',
      detail: 'Apply the opening change before editing Wall.',
    });
  }
  if (node.kind === 'revolve' && fieldKeys.has('sketchAxis')) {
    notes.push({
      id: 'revolve-sketch-axis',
      label: 'Sketch axis',
      detail: 'Sketch X/Y axes pass through the sketch origin in its own plane, not world X/Y. The profile stays unchanged.',
    });
  }
  if (node.kind === 'revolve' && fieldKeys.has('fixedAxisPosition')) {
    notes.push({
      id: 'revolve-fixed-axis',
      label: 'Fixed axis',
      detail: 'Measured in the sketch plane; only perpendicular offset changes and the axis no longer follows its original edge.',
    });
  }
  if (node.kind === 'extrude' && fieldKeys.has('cutDepthMode')) {
    notes.push({
      id: 'extrude-cut-depth',
      label: 'Cut depth',
      detail: 'Applies only to this terminal cut. Distance starts at 8 mm from the sketch; Through all tracks the current target.',
    });
  }
  if (fieldKeys.has('filletRadiusMode')) {
    notes.push({
      id: 'fillet-radius-mode',
      label: 'Radius mode',
      detail: 'Preserves the same positive radius at both ends. Apply radius edits before switching mode.',
    });
  }
  if (node.kind === 'fillet' && node.radii && !fieldKeys.has('filletRadiusMode')) {
    notes.push({
      id: 'fillet-constant-conversion',
      label: 'Constant conversion',
      detail: 'Requires two equal positive end radii on a verified single box edge. Apply equal end radii first to convert.',
    });
  }
  if (fieldKeys.has('filletSection')) {
    notes.push({
      id: 'fillet-section',
      label: 'Fillet section',
      detail: 'Keeps the same edge and radius. Conic starts at Rho 0.5. Apply section changes separately from Radius.',
    });
  }
  if (node.kind === 'split') {
    notes.push({
      id: 'split-sides',
      label: 'Split sides',
      detail:
        'Negative and Positive follow the plane normal; reversing swaps sides.' +
        (index !== nodesLength - 1
          ? ` Output side: ${node.outputSide ?? 'both'} (editable only when Split is the last feature).`
          : ''),
    });
  }
  if (node.kind === 'circular-pattern' && fieldKeys.has('span')) {
    notes.push({
      id: 'circular-spread-over',
      label: 'Spread over',
      ariaLabel: 'Spread over behavior',
      detail: '360° or more uses one full turn. Negative values reverse direction. Cannot be bound to a parameter.',
    });
  }
  if (node.kind === 'circular-pattern') {
    const overlap = circularPatternOverlapDiagnostic(node);
    if (overlap) {
      notes.push({
        id: 'circular-step-overlap',
        label: 'Overlapping copies',
        ariaLabel: 'Circular pattern overlapping copies warning',
        detail: overlap.text,
      });
    }
    notes.push({
      id: 'circular-axis-limit',
      label: 'Axis direction',
      detail: 'Editable only on a final plain-box pattern: 4 copies at 90° through the world origin without custom pivot.',
    });
  }

  return notes;
}

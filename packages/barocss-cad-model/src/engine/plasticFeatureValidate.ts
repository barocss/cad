// Shared structural field validation for plastic DFM enclosure features (#5412).
// Used by both `readStudioDocValue` (load-time rejection) and `lowerModelingFeature`
// (defense-in-depth structured `BAD_VALUE` refusal instead of raw `TypeError`).
import { isDimObject } from '../doc/dim';
import { isObj } from '../util/guards';

function isValidDimValue(value: unknown): boolean {
  return (typeof value === 'number' && Number.isFinite(value)) || isDimObject(value);
}

function isValidDim2(value: unknown): boolean {
  return Array.isArray(value) && value.length === 2 && isValidDimValue(value[0]) && isValidDimValue(value[1]);
}

interface PlasticFeatureSpec {
  readonly label: string;
  readonly coordField: 'center' | 'position';
  readonly requiredDims: readonly string[];
}

const PLASTIC_FEATURE_SPECS: Readonly<Record<string, PlasticFeatureSpec>> = {
  'mounting-boss': { label: 'Mounting boss', coordField: 'center', requiredDims: ['outerDiameter', 'height'] },
  'snap-fit': { label: 'Snap fit', coordField: 'position', requiredDims: ['baseThickness', 'tipThickness', 'beamLength', 'width', 'hookUndercut'] },
  'snap-groove': { label: 'Snap groove', coordField: 'center', requiredDims: ['width', 'height'] },
  'keyhole-slot': { label: 'Keyhole slot', coordField: 'center', requiredDims: ['headDiameter', 'neckWidth', 'slotLength'] },
  'captive-nut-slot': { label: 'Captive nut slot', coordField: 'center', requiredDims: ['acrossFlats', 'nutDepth'] },
  'panel-cutout': { label: 'Panel cutout', coordField: 'center', requiredDims: ['diameter'] },
  'cable-grommet': { label: 'Cable grommet', coordField: 'center', requiredDims: ['boreDiameter'] },
  'plastic-rest': { label: 'Plastic rest', coordField: 'center', requiredDims: ['width', 'height'] },
  'living-hinge': { label: 'Living hinge', coordField: 'center', requiredDims: ['hingeLength', 'hingeWidth', 'slitWidth', 'slitPitch', 'bridgeWidth'] },
};

/**
 * Validates required structural fields (`parent`, `face`, `center`/`position` 2-tuple, and required
 * `Dim` fields) on plastic DFM feature nodes. Returns `null` if valid or if `node.kind` is not one
 * of the validated plastic feature kinds.
 */
export function plasticFeatureFieldsProblem(node: Record<string, unknown>): string | null {
  const kind = typeof node.kind === 'string' ? node.kind : '';
  const spec = Object.prototype.hasOwnProperty.call(PLASTIC_FEATURE_SPECS, kind)
    ? PLASTIC_FEATURE_SPECS[kind]
    : undefined;
  if (!spec) return null;

  const parent = node.parent;
  if (!isObj(parent) || !Number.isInteger(parent.node) || Number(parent.node) < 0 || typeof parent.side !== 'string' || !parent.side.length) {
    return `${spec.label}: select a valid parent solid reference.`;
  }
  if (typeof node.face !== 'string' || !node.face.trim()) {
    return `${spec.label}: select a non-empty target face.`;
  }
  if (!isValidDim2(node[spec.coordField])) {
    return `${spec.label}: "${spec.coordField}" must be a finite 2D [u, v] coordinate tuple.`;
  }
  for (const field of spec.requiredDims) {
    if (!isValidDimValue(node[field])) {
      return `${spec.label}: "${field}" must be a finite dimension value.`;
    }
  }
  return null;
}

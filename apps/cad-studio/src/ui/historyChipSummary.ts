import { featureLabel, fmt, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';

export interface HistoryChipSummary {
  /** Short feature title (e.g. "Extrude 26 mm" or "Hole"). */
  label: string;
  /** Step position badge, e.g. "Step 3 / 8". */
  stepTag: string;
  /** Compact key-dimension / parameter summary, e.g. "height = hub_height (26 mm)". */
  dims: string | null;
  /** Status tags such as "suppressed", "rolled back", "held". */
  status: string | null;
  /** Full accessible tooltip combining all details. */
  tooltip: string;
  /** Secondary hint line for data-tip-desc. */
  desc: string;
}

function formatDimValue(raw: unknown, params: Record<string, number> | undefined): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return `${fmt(raw)} mm`;
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    if (typeof rec.parameter === 'string') {
      const val = params?.[rec.parameter];
      return val !== undefined ? `${rec.parameter} (${fmt(val)} mm)` : rec.parameter;
    }
    if (typeof rec.expr === 'string') return rec.expr;
  }
  return null;
}

const DIM_FIELDS: readonly [string, string][] = [
  ['height', 'H'],
  ['depth', 'D'],
  ['radius', 'R'],
  ['thickness', 'T'],
  ['distance', 'Dist'],
  ['angle', 'Angle'],
  ['count', 'Count'],
  ['size', 'Size'],
];

/** Extracts up to 2 key dimensions or parameter bindings from a ModelNode for rich hover tooltips. */
export function extractNodeDimSummary(node: ModelNode, doc: StudioDoc): string | null {
  const rec = node as unknown as Record<string, unknown>;
  const parts: string[] = [];
  for (const [key, short] of DIM_FIELDS) {
    if (parts.length >= 2) break;
    if (!(key in rec)) continue;
    const raw = rec[key];
    if (key === 'size' && Array.isArray(raw)) {
      const vals = raw.map(v => formatDimValue(v, doc.parameters)).filter(Boolean);
      if (vals.length) parts.push(vals.join(' × '));
      continue;
    }
    if (key === 'count' && typeof raw === 'number') {
      parts.push(`${short}: ${raw}×`);
      continue;
    }
    if (key === 'angle' && typeof raw === 'number') {
      parts.push(`${short}: ${fmt(raw)}°`);
      continue;
    }
    const formatted = formatDimValue(raw, doc.parameters);
    if (formatted) parts.push(`${short}: ${formatted}`);
  }
  return parts.length ? parts.join(' · ') : null;
}

/** Builds a rich, human-readable hover summary for a feature chip in FeatureHistoryBar (#1801). */
export function buildHistoryChipSummary(
  doc: StudioDoc,
  nodeIndex: number,
  markerAt: number,
): HistoryChipSummary {
  const node = doc.nodes[nodeIndex];
  const label = featureLabel(node, nodeIndex, doc.nodes);
  const stepTag = `Step ${nodeIndex + 1} / ${doc.nodes.length}`;
  const dims = extractNodeDimSummary(node, doc);

  const statuses: string[] = [];
  if (nodeIndex >= markerAt) statuses.push('rolled back');
  if (node.held) statuses.push(`held: ${node.held}`);
  else if (node.suppressed) statuses.push('suppressed');
  if (node.rematched) {
    statuses.push(`rematched: ${Object.entries(node.rematched).map(([now, was]) => `${was} → ${now}`).join(', ')}`);
  }
  const status = statuses.length ? statuses.join(' · ') : null;

  const isSketch = node.kind === 'sketch' || node.kind === 'driven-sketch';
  const actionHint = isSketch
    ? 'Click to pick/edit · Double-click to roll back here'
    : 'Click to edit · Double-click to roll back here · Right-click for options';

  const descParts = [stepTag, dims, status, actionHint].filter(Boolean);
  const desc = descParts.join(' · ');
  const tooltip = `${label} (${stepTag})${dims ? ` · ${dims}` : ''}${status ? ` · [${status}]` : ''} · ${actionHint}`;

  return { label, stepTag, dims, status, tooltip, desc };
}

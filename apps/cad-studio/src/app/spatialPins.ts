import type { Selection } from '@barocss/cad-model/app/commands';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';

export type SpatialPinEntityKind = 'face' | 'edge' | 'body' | 'vertex';

export interface SpatialPinEntity {
  readonly kind: SpatialPinEntityKind;
  /** Persistent B-Rep name (e.g. "n1.top", "n1.e0", "b1") or formatted vertex coordinate. */
  readonly name: string;
}

export interface SpatialPinAnchor {
  readonly x: number;
  readonly y: number;
}

export interface SpatialPin {
  /** Monotonic 1-based pin index (#1, #2, ...). */
  readonly index: number;
  /** Canonical deduplication key derived from sorted entities. */
  readonly key: string;
  /** Persistent B-Rep entities referenced by this pin. */
  readonly entities: readonly SpatialPinEntity[];
  /** Concise human-readable target summary. */
  readonly label: string;
  /** Optional 3D model point in millimetres where the pin was dropped. */
  readonly point?: Vec3 | null;
  /** Optional stage-relative pixel anchor for inline popover placement. */
  readonly anchor?: SpatialPinAnchor | null;
}

export interface SpatialPinChatChip {
  readonly kind: 'face' | 'edge' | 'body';
  readonly name: string;
}

function roundCoord(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/** Whether the current selection includes any 3D geometry (faces, edges, bodies, or vertices). */
export function hasGeometrySelection(selection: Selection): boolean {
  return (
    selection.faces.length > 0
    || selection.edges.length > 0
    || selection.bodies.length > 0
    || (selection.vertices?.length ?? 0) > 0
  );
}

/** Resolve persistent B-Rep entity names from the active viewport selection. */
export function extractSpatialPinEntities(
  selection: Selection,
  bodies: readonly BodyResult[],
): SpatialPinEntity[] {
  const seen = new Set<string>();
  const out: SpatialPinEntity[] = [];
  const push = (kind: SpatialPinEntityKind, name: string | undefined) => {
    if (!name) return;
    const token = `${kind}:${name}`;
    if (seen.has(token)) return;
    seen.add(token);
    out.push({ kind, name });
  };

  for (const face of selection.faces) {
    const raw = bodies[face.body]?.mesh.faces[face.face]?.name;
    push('face', raw?.split('+')[0]);
  }
  for (const edge of selection.edges) {
    const raw = bodies[edge.body]?.mesh.edges[edge.edge]?.names[0];
    push('edge', raw);
  }
  for (const bodyIndex of selection.bodies) {
    push('body', bodies[bodyIndex]?.key);
  }
  for (const vertex of selection.vertices ?? []) {
    const bodyKey = bodies[vertex.body]?.key ?? `b${vertex.body + 1}`;
    const coords = `${roundCoord(vertex.at[0])},${roundCoord(vertex.at[1])},${roundCoord(vertex.at[2])}`;
    push('vertex', `${bodyKey}@(${coords})`);
  }
  return out.slice(0, 12);
}

/** Build a stable deduplication key from a list of pin entities. */
export function spatialPinKey(entities: readonly SpatialPinEntity[]): string {
  return [...entities]
    .map(entity => `${entity.kind}:${entity.name}`)
    .sort()
    .join('|');
}

/** Compact display label for a pin's entities (e.g. "n1.top" or "n1.top +2"). */
export function formatSpatialPinLabel(entities: readonly SpatialPinEntity[]): string {
  if (!entities.length) return 'Model';
  if (entities.length === 1) return entities[0].name;
  if (entities.length === 2) return `${entities[0].name}, ${entities[1].name}`;
  return `${entities[0].name} +${entities.length - 1}`;
}

/**
 * Drop a numbered spatial pin for the given entities, or reuse an existing pin
 * referencing the exact same entity set so duplicate pins do not accumulate.
 */
export function addOrReuseSpatialPin(
  pins: readonly SpatialPin[],
  entities: readonly SpatialPinEntity[],
  options: { point?: Vec3 | null; anchor?: SpatialPinAnchor | null } = {},
): { pins: SpatialPin[]; activePin: SpatialPin | null; created: boolean } {
  if (!entities.length) {
    return { pins: [...pins], activePin: pins.at(-1) ?? null, created: false };
  }
  const key = spatialPinKey(entities);
  const existingIndex = pins.findIndex(pin => pin.key === key);
  if (existingIndex >= 0) {
    const current = pins[existingIndex];
    const updated: SpatialPin = {
      ...current,
      ...(options.point !== undefined ? { point: options.point } : {}),
      ...(options.anchor !== undefined ? { anchor: options.anchor } : {}),
    };
    const next = pins.map((pin, idx) => (idx === existingIndex ? updated : pin));
    return { pins: next, activePin: updated, created: false };
  }
  const nextIndex = pins.reduce((max, pin) => Math.max(max, pin.index), 0) + 1;
  const created: SpatialPin = {
    index: nextIndex,
    key,
    entities: [...entities],
    label: formatSpatialPinLabel(entities),
    ...(options.point ? { point: options.point } : {}),
    ...(options.anchor ? { anchor: options.anchor } : {}),
  };
  return { pins: [...pins, created], activePin: created, created: true };
}

/** Remove one spatial pin by its 1-based index. */
export function removeSpatialPin(pins: readonly SpatialPin[], index: number): SpatialPin[] {
  return pins.filter(pin => pin.index !== index);
}

/** Build the inline prompt input placeholder referencing the active pin. */
export function formatSpatialPinPlaceholder(
  activePin: SpatialPin | null,
  pins: readonly SpatialPin[],
): string {
  if (activePin) return `Ask AI about #${activePin.index} (${activePin.label})…`;
  if (pins.length === 1) return `Ask AI about #${pins[0].index} (${pins[0].label})…`;
  if (pins.length > 1) return `Ask AI about ${pins.map(pin => `#${pin.index}`).join(', ')}…`;
  return 'Ask AI about this model…';
}

const PIN_ENTITY_KIND_ORDER: readonly SpatialPinEntityKind[] = ['face', 'edge', 'body', 'vertex'];

function formatPinEntities(entities: readonly SpatialPinEntity[]): string {
  const parts: string[] = [];
  for (const kind of PIN_ENTITY_KIND_ORDER) {
    const names = entities.filter(entity => entity.kind === kind).map(entity => entity.name);
    if (!names.length) continue;
    const plural = names.length > 1 ? (kind === 'body' ? 'bodies' : kind === 'vertex' ? 'vertices' : `${kind}s`) : kind;
    parts.push(`${plural} ${names.join(', ')}`);
  }
  return parts.join('; ');
}

/**
 * Format a structured user prompt that explicitly maps numbered spatial pins
 * (`#1`, `#2`, …) to their persistent B-Rep entity names (and optional 3D coordinates).
 */
export function formatSpatialPinPrompt(
  question: string,
  pins: readonly SpatialPin[],
): string {
  const trimmed = question.trim();
  if (!trimmed) return '';
  if (!pins.length) return trimmed;
  const refs = pins.map(pin => {
    const entities = formatPinEntities(pin.entities);
    const point = pin.point
      ? ` @ (${roundCoord(pin.point[0])}, ${roundCoord(pin.point[1])}, ${roundCoord(pin.point[2])} mm)`
      : '';
    return `#${pin.index} (${entities}${point})`;
  });
  return `${trimmed}\n\n[Spatial pins: ${refs.join('; ')}]`;
}

/** Convert spatial pins into deduplicated chat context chips (`face` / `edge` / `body`). */
export function spatialPinContextChips(pins: readonly SpatialPin[]): SpatialPinChatChip[] {
  const seen = new Set<string>();
  const chips: SpatialPinChatChip[] = [];
  for (const pin of pins) {
    for (const entity of pin.entities) {
      if (entity.kind === 'vertex') continue;
      const key = `${entity.kind}:${entity.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      chips.push({ kind: entity.kind, name: entity.name });
    }
  }
  return chips.slice(0, 12);
}
